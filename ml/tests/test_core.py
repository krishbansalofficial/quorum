"""The leakage rules and the scoring maths: the parts that make the numbers wrong without crashing."""

import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

import numpy as np
import polars as pl

ROOT = Path(__file__).resolve().parent.parent
sys.path[:0] = [str(ROOT / "features"), str(ROOT / "train")]
from build import snapshot_time  # noqa: E402
from metrics import brier, ece, paired_bootstrap  # noqa: E402
from train import split  # noqa: E402

D = timedelta(days=7)
END = datetime(2026, 6, 15, tzinfo=timezone.utc)


def test_snapshot_anchors_on_schedule_not_on_close():
    # Closing early must not move the snapshot: an early close is evidence of YES.
    assert snapshot_time(END, END - timedelta(days=2), D) == END - D
    assert snapshot_time(END, END + timedelta(days=3), D) == END - D


def test_snapshot_drops_markets_over_before_it():
    assert snapshot_time(END, END - timedelta(days=10), D) is None
    assert snapshot_time(END, END - D, D) is None  # closed at the snapshot itself: price already final


def test_split_never_puts_one_event_on_both_sides():
    t0 = datetime(2026, 1, 1, tzinfo=timezone.utc)
    df = pl.DataFrame({"event_id": [f"e{i // 3}" for i in range(60)], "t": [t0 + timedelta(days=i // 3) for i in range(60)]})
    train, test = split(df)
    assert set(train["event_id"]).isdisjoint(test["event_id"])
    assert train["t"].max() <= test["t"].min()  # and test events are the later ones


def test_metrics():
    y = np.array([1, 0, 1, 0])
    assert brier(np.array([1, 0, 1, 0.0]), y) == 0
    assert brier(np.full(4, 0.5), y) == 0.25
    assert ece(np.full(4, 0.5), y) == 0  # 50% forecasts, 50% happened: calibrated if uninformative


def test_stacking_learns_to_trust_the_informative_agent():
    from stacking import evaluate

    rng = np.random.default_rng(2)
    n = 120
    truth = rng.uniform(0.05, 0.95, n)
    y = (rng.uniform(size=n) < truth).astype(int)
    noise = lambda s: np.clip(truth + rng.normal(0, s, n), 0.02, 0.98)  # noqa: E731
    df = pl.DataFrame({"market_id": [f"m{i}" for i in range(n)], "quinn": noise(0.03), "mara": rng.uniform(0.05, 0.95, n),
                       "atlas": rng.uniform(0.05, 0.95, n), "rhea": rng.uniform(0.05, 0.95, n), "crowd": noise(0.25),
                       "committee": np.full(n, 0.5), "outcome": y})
    r = evaluate(df)
    assert r["coefficients"]["quinn"] == max(r["coefficients"].values())  # the sharp agent gets the most weight
    assert r["brier"]["stacking_loo"] < r["brier"]["committee"]


def test_bootstrap_sees_a_real_gap_and_no_fake_one():
    rng = np.random.default_rng(1)
    y = rng.integers(0, 2, 400).astype(float)
    groups = np.repeat(np.arange(100), 4)
    sharp = np.clip(y * 0.8 + 0.1 + rng.normal(0, 0.05, 400), 0, 1)
    diff, lo, hi = paired_bootstrap(sharp, np.full(400, 0.5), y, groups)
    assert diff < 0 and hi < 0  # clearly better than a coin flip
    _, lo, hi = paired_bootstrap(sharp, sharp, y, groups)
    assert lo == hi == 0  # identical forecasts: no difference
