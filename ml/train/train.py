"""Train forecasters on point-in-time market features and compare them with the crowd.

Reads ml/data/features.parquet (features/build.py). Every run is logged to MLflow (ml/mlflow.db); the champion
is picked by forward-chaining cross-validation on the training events only, then scored once on later, held-out events.
It replaces ml/models/forecaster.joblib only if it beats the current one on the same test set (the promotion gate).

  uv run python train/train.py
  uv run mlflow ui --backend-store-uri sqlite:///mlflow.db     # browse runs at http://127.0.0.1:5000
"""

import json
import sys
from pathlib import Path

import joblib
import lightgbm as lgb
import matplotlib
import mlflow
import mlflow.sklearn
import numpy as np
import polars as pl
import skops.io as sio
from sklearn.base import clone
from sklearn.compose import ColumnTransformer
from sklearn.impute import SimpleImputer
from sklearn.linear_model import LogisticRegression
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import OneHotEncoder, StandardScaler

sys.path.insert(0, str(Path(__file__).parent))
from metrics import brier, ece, log_loss, paired_bootstrap  # noqa: E402

matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
NUMERIC = ["price_logit", "momentum_7d", "vol_30d", "days_traded_30d", "days_open"]
CATEGORICAL = ["category", "platform"]
TEST_FRAC = 0.25


def split(df: pl.DataFrame) -> tuple[pl.DataFrame, pl.DataFrame]:
    """Whole events, by time: the test set is each platform's latest quarter of events, none of them in training.

    Per platform, because the platforms' histories cover different periods: one cutoff left Polymarket with 19 test markets.
    """
    platform = pl.col("platform").first() if "platform" in df.columns else pl.lit("all")
    events = df.group_by("event_id").agg(pl.col("t").max(), platform.alias("platform"))
    ranked = events.with_columns(pl.col("t").rank("ordinal").over("platform").alias("r"), pl.len().over("platform").alias("n"))
    test_events = ranked.filter(pl.col("r") > pl.col("n") * (1 - TEST_FRAC))["event_id"].implode()
    return df.filter(~pl.col("event_id").is_in(test_events)), df.filter(pl.col("event_id").is_in(test_events))


def prep(numeric: list[str]) -> ColumnTransformer:
    cols = [("num", make_pipeline(SimpleImputer(strategy="constant", fill_value=0.0), StandardScaler()), numeric)]
    if numeric != ["price_logit"]:
        cols.append(("cat", OneHotEncoder(handle_unknown="ignore"), CATEGORICAL))
    return ColumnTransformer(cols)


class Crowd:
    """The market price as the forecast: the baseline every model must beat."""

    def fit(self, X, y):
        return self

    def predict_proba(self, X):
        p = 1 / (1 + np.exp(-X["price_logit"].to_numpy()))
        return np.column_stack([1 - p, p])

    def get_params(self, deep=True):
        return {}


MODELS = {
    "crowd": Crowd(),
    # Logistic regression on the crowd's log-odds alone: corrects a systematic tilt such as the favourite-longshot bias.
    "recalibrated_crowd": make_pipeline(prep(["price_logit"]), LogisticRegression(C=1.0)),
    "logistic": make_pipeline(prep(NUMERIC), LogisticRegression(C=0.5, max_iter=1000)),
    # Small and heavily regularised: there are hundreds of events, not millions of rows.
    "lightgbm": make_pipeline(
        prep(NUMERIC),
        lgb.LGBMClassifier(n_estimators=200, learning_rate=0.03, num_leaves=7, min_child_samples=30, subsample=0.8,
                           subsample_freq=1, colsample_bytree=0.8, reg_lambda=1.0, verbose=-1, random_state=0),
    ),
}


def reliability_plot(preds: dict[str, np.ndarray], y: np.ndarray, path: Path) -> None:
    fig, ax = plt.subplots(figsize=(5, 5))
    ax.plot([0, 1], [0, 1], ls="--", c="grey", lw=1, label="perfect")
    for name, p in preds.items():
        bins = np.minimum((p * 10).astype(int), 9)
        xs = [p[bins == b].mean() for b in range(10) if np.any(bins == b)]
        ys = [y[bins == b].mean() for b in range(10) if np.any(bins == b)]
        ax.plot(xs, ys, marker="o", lw=1.5, label=name)
    ax.set(xlabel="Forecast probability", ylabel="Observed YES frequency", title="Reliability on held-out events")
    ax.legend(fontsize=8)
    fig.tight_layout()
    fig.savefig(path, dpi=150)
    plt.close(fig)


def forward_cv(model, X, y, groups: np.ndarray, times: np.ndarray, folds: int = 5) -> tuple[np.ndarray, np.ndarray]:
    """Forward-chaining CV over whole events: each fold is scored by a model fit only on earlier events.

    Plain GroupKFold mixes past and future events, which flattered LightGBM here (best CV, worst test).
    Returns (predictions, mask): the first fold has no past to learn from, so it has no prediction.
    """
    first = {}
    for g, t in zip(groups, times):
        first[g] = min(first.get(g, t), t)
    order = sorted(first, key=first.get)
    fold_of = {g: i * folds // len(order) for i, g in enumerate(order)}
    fold = np.array([fold_of[g] for g in groups])
    p = np.full(len(y), np.nan)
    for k in range(1, folds):
        fit, score = fold < k, fold == k
        p[score] = clone(model).fit(X[fit], y[fit]).predict_proba(X[score])[:, 1]
    return p, ~np.isnan(p)


def main() -> None:
    df = pl.read_parquet(ROOT / "data" / "features.parquet")
    train, test = split(df)
    ttr = train["t"].to_numpy()
    Xtr, ytr, gtr = train.select(NUMERIC + CATEGORICAL).to_pandas(), train["outcome"].to_numpy(), train["event_id"].to_numpy()
    Xte, yte, gte = test.select(NUMERIC + CATEGORICAL).to_pandas(), test["outcome"].to_numpy(), test["event_id"].to_numpy()
    print(f"train: {train.height} markets / {len(set(gtr))} events · test: {test.height} markets / {len(set(gte))} events")

    mlflow.set_tracking_uri(f"sqlite:///{(ROOT / 'mlflow.db').as_posix()}")
    mlflow.set_experiment("quorum-tabular")
    crowd_test = MODELS["crowd"].predict_proba(Xte)[:, 1]
    results, preds = {}, {}

    for name, model in MODELS.items():
        with mlflow.start_run(run_name=name) as run:
            p_cv, scored = forward_cv(model, Xtr, ytr, gtr, ttr)
            model.fit(Xtr, ytr)
            p = model.predict_proba(Xte)[:, 1]
            diff, lo, hi = paired_bootstrap(p, crowd_test, yte, gte)
            m = {"cv_brier": brier(p_cv[scored], ytr[scored]), "test_brier": brier(p, yte), "test_log_loss": log_loss(p, yte),
                 "test_ece": ece(p, yte), "brier_vs_crowd": diff, "brier_vs_crowd_lo": lo, "brier_vs_crowd_hi": hi}
            mlflow.log_params({"model": name, "features": ",".join(NUMERIC + CATEGORICAL) if name not in ("crowd", "recalibrated_crowd") else "price_logit",
                               "n_train": len(ytr), "n_test": len(yte), "test_frac": TEST_FRAC})
            mlflow.log_metrics(m)
            uri = None
            if name != "crowd":
                # skops only reloads types it is told to trust; these are the ones in a model this run just built.
                trusted = sio.get_untrusted_types(data=sio.dumps(model))
                uri = mlflow.sklearn.log_model(model, name="model", input_example=Xtr.head(3), skops_trusted_types=trusted).model_uri
            results[name], preds[name] = {**m, "run_id": run.info.run_id, "model_uri": uri}, p

    export_recalibration(MODELS["recalibrated_crowd"], results["recalibrated_crowd"])
    reports = ROOT / "reports"
    reports.mkdir(exist_ok=True)
    reliability_plot(preds, yte, reports / "reliability.png")

    print(f"\n{'model':<20}{'cv Brier':>10}{'test Brier':>12}{'log loss':>10}{'ECE':>8}   vs crowd (95% CI, by event)")
    for name, r in results.items():
        print(f"{name:<20}{r['cv_brier']:>10.4f}{r['test_brier']:>12.4f}{r['test_log_loss']:>10.4f}{r['test_ece']:>8.4f}   "
              f"{r['brier_vs_crowd']:+.4f} [{r['brier_vs_crowd_lo']:+.4f}, {r['brier_vs_crowd_hi']:+.4f}]")

    # Per platform: Polymarket's endDate is a true schedule, so its snapshots are the clean result (see ingest/).
    by_platform = {}
    for plat in ("Polymarket", "Kalshi"):
        mask = test["platform"].to_numpy() == plat
        if mask.sum() < 20:
            continue
        print(f"\n{plat} only ({mask.sum()} markets, {len(set(gte[mask]))} events)")
        by_platform[plat] = {}
        for name, p in preds.items():
            d, lo, hi = paired_bootstrap(p[mask], crowd_test[mask], yte[mask], gte[mask])
            by_platform[plat][name] = {"test_brier": brier(p[mask], yte[mask]), "vs_crowd": [d, lo, hi]}
            print(f"  {name:<20}{brier(p[mask], yte[mask]):>8.4f}   {d:+.4f} [{lo:+.4f}, {hi:+.4f}]")
    (reports / "results.json").write_text(json.dumps(
        {"n_train": len(ytr), "n_test": len(yte), "events_test": len(set(gte)),
         "overall": {n: {k: v for k, v in r.items() if k not in ("run_id", "model_uri")} for n, r in results.items()},
         "by_platform": by_platform}, indent=2))

    # Champion by cross-validation on training events only, so the test set is never used to choose.
    # The gate may refuse it; then the next by CV gets its turn. The crowd itself is never served: it needs no model.
    for name in sorted((n for n in results if n != "crowd"), key=lambda n: results[n]["cv_brier"]):
        if promote(name, MODELS[name], results[name], Xte, yte):
            break


def export_recalibration(pipe, r: dict) -> None:
    """The recalibrated crowd is two numbers: p = sigmoid(a · logit(price) + b). Folding the scaler into them lets
    the Next.js app compute it inline (lib/providers.ts), so serving this model needs no server at all."""
    scaler = pipe[0].named_transformers_["num"][-1]
    coef, intercept = pipe[-1].coef_[0][0], pipe[-1].intercept_[0]
    a = coef / scaler.scale_[0]
    b = intercept - coef * scaler.mean_[0] / scaler.scale_[0]
    out = {"a": float(a), "b": float(b), "test_brier": r["test_brier"], "brier_vs_crowd": [r["brier_vs_crowd"], r["brier_vs_crowd_lo"], r["brier_vs_crowd_hi"]]}
    (ROOT / "models").mkdir(exist_ok=True)
    (ROOT / "models" / "recalibration.json").write_text(json.dumps(out, indent=2))


def promote(name: str, model, r: dict, Xte, yte) -> bool:
    """Serve the new model only if it isn't significantly worse than the crowd (95% interval, by event) and beats
    the current model on the same held-out events.

    This gate reads the test set, but only to say yes or no to deploying; candidates are ranked by CV.
    """
    models = ROOT / "models"
    models.mkdir(exist_ok=True)
    meta_path, model_path = models / "forecaster.json", models / "forecaster.joblib"
    if r["brier_vs_crowd_lo"] > 0:
        print(f"Not promoted: {name} is significantly worse than the crowd ({r['brier_vs_crowd']:+.4f}, "
              f"interval [{r['brier_vs_crowd_lo']:+.4f}, {r['brier_vs_crowd_hi']:+.4f}]).")
        return False
    if model_path.exists():
        # joblib unpickles: safe only because this file is written by this script, never downloaded.
        current = brier(joblib.load(model_path).predict_proba(Xte)[:, 1], yte)
        if current <= r["test_brier"]:
            print(f"\nKept the current model (Brier {current:.4f} on this test set); {name} scored {r['test_brier']:.4f}.")
            return False
    joblib.dump(model, model_path)
    meta = {"model": name, "features": NUMERIC + CATEGORICAL, **{k: v for k, v in r.items() if k not in ("run_id", "model_uri")},
            "mlflow_run_id": r["run_id"]}
    meta_path.write_text(json.dumps(meta, indent=2))
    mlflow.register_model(r["model_uri"], "quorum-forecaster")
    print(f"\nPromoted {name} (cv Brier {r['cv_brier']:.4f}, test {r['test_brier']:.4f}) → models/forecaster.joblib, registered in MLflow.")
    return True


if __name__ == "__main__":
    main()
