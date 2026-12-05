"""Drift check: are today's open markets still like the ones the model was trained on?

Population Stability Index per feature, training snapshots vs today's busiest open markets.
PSI < 0.1 stable · 0.1–0.25 watch · > 0.25 drifted. Exits 1 on drift, so a scheduled CI job fails loudly.

  uv run python monitor/drift.py
"""

import json
import sys
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
import polars as pl

ROOT = Path(__file__).resolve().parent.parent
sys.path[:0] = [str(ROOT / "ingest"), str(ROOT / "features")]
from build import make_features  # noqa: E402
from live import live_market, open_market_ids  # noqa: E402

NUMERIC = ["price_logit", "momentum_7d", "vol_30d", "days_traded_30d", "days_open"]
CATEGORICAL = ["category", "platform"]
WATCH, DRIFT = 0.1, 0.25
MIN_LIVE = 30  # fewer, and one odd event swings every PSI


def psi(expected: np.ndarray, actual: np.ndarray) -> float:
    """Bins from the training quantiles; a small floor keeps empty bins from dividing by zero."""
    expected, actual = expected[~np.isnan(expected)], actual[~np.isnan(actual)]
    if not len(expected) or not len(actual):
        return float("nan")
    edges = np.unique(np.quantile(expected, np.linspace(0, 1, 11)))
    e = np.histogram(np.clip(expected, edges[0], edges[-1]), edges)[0] / len(expected)
    a = np.histogram(np.clip(actual, edges[0], edges[-1]), edges)[0] / len(actual)
    e, a = np.maximum(e, 1e-4), np.maximum(a, 1e-4)
    return float(np.sum((a - e) * np.log(a / e)))


def psi_categorical(expected: pl.Series, actual: pl.Series) -> float:
    levels = set(expected.unique()) | set(actual.unique())
    e = np.array([max((expected == v).mean(), 1e-4) for v in levels])
    a = np.array([max((actual == v).mean(), 1e-4) for v in levels])
    return float(np.sum((a - e) * np.log(a / e)))


def main() -> int:
    train = pl.read_parquet(ROOT / "data" / "features.parquet")
    now = datetime.now(timezone.utc)
    frames = []
    for mid in open_market_ids(now):
        try:
            frames.append(make_features(*live_market(mid, now)))
        except Exception as err:  # noqa: BLE001 — one bad market shouldn't stop the check
            print(f"  skipped {mid}: {err}")
    live = pl.concat([f for f in frames if not f.is_empty()], how="diagonal_relaxed")
    if live.height < MIN_LIVE:
        print(f"Only {live.height} open markets close in 3-14 days; need {MIN_LIVE} for a meaningful PSI. No verdict.")
        return 0

    report = {f: psi(train[f].to_numpy().astype(float), live[f].to_numpy().astype(float)) for f in NUMERIC}
    report |= {f: psi_categorical(train[f], live[f]) for f in CATEGORICAL}
    print(f"{live.height} open markets vs {train.height} training snapshots")
    for f, v in report.items():
        print(f"  {f:<16} PSI {v:6.3f}  {'DRIFT' if v > DRIFT else 'watch' if v > WATCH else 'ok'}")
    (ROOT / "reports").mkdir(exist_ok=True)
    (ROOT / "reports" / "drift.json").write_text(json.dumps({"at": now.isoformat(), "n_live": live.height, "psi": report}, indent=2))
    return 1 if any(v > DRIFT for v in report.values()) else 0


if __name__ == "__main__":
    sys.exit(main())
