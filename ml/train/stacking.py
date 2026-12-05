"""Learned aggregation: can a model combine the agents better than the hand-set log-odds pool?

Reads the committee's logged calls (calibration_calls, DATABASE_URL), checks which markets have resolved, and
fits a logistic regression on each core agent's final log-odds plus the crowd's: stacking. It is scored with
leave-one-out predictions next to the shipped committee and the crowd, with an event-level bootstrap interval.
Writes models/stacking.json (coefficients + scores) when there are enough resolved calls to say anything.

  DATABASE_URL=... uv run python train/stacking.py
"""

import json
import os
import sys
from pathlib import Path

import numpy as np
import polars as pl
from sklearn.linear_model import LogisticRegression
from sklearn.model_selection import LeaveOneOut, cross_val_predict

ROOT = Path(__file__).resolve().parent.parent
sys.path[:0] = [str(ROOT / "train"), str(ROOT / "ingest")]
from metrics import brier, paired_bootstrap  # noqa: E402

CORE = ["quinn", "mara", "atlas", "rhea"]  # lib/agents.ts CORE_AGENTS: Gilbert, Ida, Barbara, Glenn
INPUTS = [*CORE, "crowd"]
MIN_CALLS = 30  # below this the interval is too wide to mean anything


def logit(p: np.ndarray) -> np.ndarray:
    p = np.clip(p, 0.01, 0.99)  # same clamp as lib/forecast.ts
    return np.log(p / (1 - p))


def evaluate(df: pl.DataFrame) -> dict:
    """df: one row per resolved call, with INPUTS and `committee` as probabilities and `outcome` 0/1."""
    X, y = logit(df.select(INPUTS).to_numpy().astype(float)), df["outcome"].to_numpy()
    # Strong L2 (C=0.3): with tens of calls the coefficients must stay near an even blend.
    model = LogisticRegression(C=0.3)
    p_stack = cross_val_predict(model, X, y, cv=LeaveOneOut(), method="predict_proba")[:, 1]
    model.fit(X, y)
    groups = df["market_id"].to_numpy()
    committee, crowd = df["committee"].to_numpy(), df["crowd"].to_numpy()
    d_comm, lo_comm, hi_comm = paired_bootstrap(p_stack, committee, y, groups)
    d_crowd, lo_crowd, hi_crowd = paired_bootstrap(p_stack, crowd, y, groups)
    return {
        "n": len(y),
        "brier": {"stacking_loo": brier(p_stack, y), "committee": brier(committee, y), "crowd": brier(crowd, y)},
        "stacking_vs_committee": [d_comm, lo_comm, hi_comm],
        "stacking_vs_crowd": [d_crowd, lo_crowd, hi_crowd],
        "coefficients": dict(zip(INPUTS, map(float, model.coef_[0]))),
        "intercept": float(model.intercept_[0]),
    }


def resolved_calls() -> pl.DataFrame:
    import psycopg  # train-group dependency, only needed here

    from fetch_resolved import GAMMA, KALSHI, get

    with psycopg.connect(os.environ["DATABASE_URL"]) as conn:
        rows = conn.execute(
            """SELECT DISTINCT ON (market_id) market_id, committee, crowd, agents
               FROM calibration_calls WHERE official AND agents IS NOT NULL ORDER BY market_id, called_at"""
        ).fetchall()  # each market's first call: the one /calibration scores

    def outcome(market_id: str) -> int | None:
        if market_id.startswith("pm-"):
            g = get(f"{GAMMA}/markets/{market_id[3:]}")
            yes = float(json.loads(g["outcomePrices"])[0]) if g.get("closed") else None
            return int(yes) if yes in (0.0, 1.0) else None
        result = get(f"{KALSHI}/markets/{market_id[3:]}")["market"].get("result")
        return {"yes": 1, "no": 0}.get(result)

    out = []
    for market_id, committee, crowd, agents in rows:
        final = {a: (agents.get(a) or {}).get("revised") or (agents.get(a) or {}).get("opening") for a in CORE}
        if any(not isinstance(v, (int, float)) for v in final.values()):
            continue
        try:
            o = outcome(market_id)
        except Exception as err:  # noqa: BLE001
            print(f"  could not check {market_id}: {err}")
            continue
        if o is not None:
            out.append({"market_id": market_id, **final, "crowd": crowd, "committee": committee, "outcome": o})
    return pl.DataFrame(out)


def load_env() -> None:
    """Fill unset variables from the app's .env.local, as Next.js and scripts/*.mjs do. Values are never printed."""
    path = ROOT.parent / ".env.local"
    if path.exists():
        for line in path.read_text(encoding="utf-8").splitlines():
            key, sep, value = line.partition("=")
            if sep and not key.startswith("#"):
                os.environ.setdefault(key.strip(), value.strip())


def main() -> None:
    load_env()
    if not os.environ.get("DATABASE_URL"):
        sys.exit("DATABASE_URL is not set: stacking trains on the committee's logged calls")
    df = resolved_calls()
    print(f"{df.height} resolved calls with all four agents' numbers")
    if df.height < MIN_CALLS:
        print(f"Need at least {MIN_CALLS}: keep the forward test running and re-run this later.")
        return
    r = evaluate(df)
    for name, b in r["brier"].items():
        print(f"  {name:<14} Brier {b:.4f}")
    d, lo, hi = r["stacking_vs_committee"]
    print(f"  stacking − committee: {d:+.4f} [{lo:+.4f}, {hi:+.4f}]  ({'better' if hi < 0 else 'worse' if lo > 0 else 'no clear difference'})")
    (ROOT / "models").mkdir(exist_ok=True)
    (ROOT / "models" / "stacking.json").write_text(json.dumps(r, indent=2))


if __name__ == "__main__":
    main()
