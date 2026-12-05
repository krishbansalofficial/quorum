"""Scoring for probability forecasts: Brier, log loss, calibration error, and an event-level bootstrap."""

import numpy as np


def brier(p: np.ndarray, y: np.ndarray) -> float:
    return float(np.mean((p - y) ** 2))


def log_loss(p: np.ndarray, y: np.ndarray) -> float:
    p = np.clip(p, 1e-4, 1 - 1e-4)  # a 0% call on a YES would be infinite loss
    return float(-np.mean(y * np.log(p) + (1 - y) * np.log(1 - p)))


def ece(p: np.ndarray, y: np.ndarray, bins: int = 10) -> float:
    """Expected calibration error: |forecast − frequency| per probability bin, weighted by the bin's size."""
    idx = np.minimum((p * bins).astype(int), bins - 1)
    return float(sum(abs(p[idx == b].mean() - y[idx == b].mean()) * np.sum(idx == b) for b in range(bins) if np.any(idx == b)) / len(p))


def paired_bootstrap(p_a: np.ndarray, p_b: np.ndarray, y: np.ndarray, groups: np.ndarray, n: int = 4000, seed: int = 0):
    """Brier(a) − Brier(b) with a 95% interval, resampling whole events.

    Markets in one event ("who wins the World Cup": one market per team) move together, so resampling single
    markets would treat them as independent and make the interval falsely narrow.
    Negative = a beats b. An interval that excludes 0 is a real difference at this sample size.
    """
    diff = (p_a - y) ** 2 - (p_b - y) ** 2
    _, inv = np.unique(groups, return_inverse=True)
    sums, counts = np.bincount(inv, diff), np.bincount(inv)
    draws = np.random.default_rng(seed).integers(0, len(counts), size=(n, len(counts)))
    stats = sums[draws].sum(1) / counts[draws].sum(1)
    lo, hi = np.percentile(stats, [2.5, 97.5])
    return float(diff.mean()), float(lo), float(hi)
