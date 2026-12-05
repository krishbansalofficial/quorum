"""Point-in-time features: what was knowable about each market at its snapshot time, and nothing after.

Reads ml/data/{markets,prices}.parquet (from ingest/fetch_resolved.py), writes ml/data/features.parquet
and prints the crowd's Brier score at the snapshot, which is the benchmark every model has to beat.

  uv run python features/build.py
"""

from datetime import datetime, timedelta
from pathlib import Path

import polars as pl

DATA = Path(__file__).resolve().parent.parent / "data"
HORIZON = timedelta(days=7)  # forecast this long before the market's scheduled end
STALE = timedelta(days=3)  # a last price older than this at the snapshot means nobody was trading


def snapshot_time(scheduled_end: datetime, resolved_at: datetime | None, horizon: timedelta) -> datetime | None:
    """When to read this market's features, or None to leave it out of the dataset.

    This is the leakage-critical choice. Things to weigh:
      - Many "by <date>" markets resolve YES early (the event happens), so resolved_at < scheduled_end.
      - Anchoring on resolved_at leaks: an early close is itself evidence of YES.
      - Anchoring on scheduled_end and dropping markets already resolved by then biases the set toward NO.
    """
    # Anchor on the schedule, never on when it actually closed. Markets already over by the snapshot are dropped;
    # main() reports how many and how YES-heavy they were, so the bias is measured rather than hidden.
    t = scheduled_end - horizon
    if resolved_at is not None and resolved_at <= t:
        return None
    return t


def logit(col: str) -> pl.Expr:
    p = pl.col(col).clip(0.01, 0.99)
    return (p / (1 - p)).log()


def main() -> None:
    markets = pl.read_parquet(DATA / "markets.parquet")
    prices = pl.read_parquet(DATA / "prices.parquet").sort("ts")

    times = [snapshot_time(e, r, HORIZON) for e, r in zip(markets["scheduled_end"], markets["resolved_at"])]
    early = markets.filter(pl.Series([t is None for t in times]))
    if early.height:
        print(f"Dropped {early.height} markets over before their snapshot; {early['outcome'].mean():.0%} of them resolved YES "
              f"(vs {markets['outcome'].mean():.0%} overall): that is the selection bias of this rule")
    snap = markets.with_columns(pl.Series("t", times, dtype=pl.Datetime("us", "UTC"))).drop_nulls("t")
    features = make_features(snap, prices)
    features.write_parquet(DATA / "features.parquet")

    brier = ((features["price"] - features["outcome"]) ** 2).mean()
    print(f"{features.height} of {markets.height} markets kept, {features['event_id'].n_unique()} events, YES rate {features['outcome'].mean():.1%}")
    print(f"Crowd Brier at snapshot: {brier:.4f}  (always-50% scores 0.25; lower is better)")


def make_features(snap: pl.DataFrame, prices: pl.DataFrame) -> pl.DataFrame:
    """Features for each row of `snap` (market_id, t, created_at, scheduled_end, ...) from prices up to its t.

    The one feature code path: training calls it with historical snapshots, the API (serve/app.py) with t = now.
    Other columns in `snap` (outcome, event_id, ...) pass through.
    """
    prices = prices.sort("ts")
    snap = snap.with_columns((pl.col("t") - pl.duration(days=7)).alias("t_week_ago")).sort("t")
    # Last known price at or before t, and a week earlier: backward as-of joins can't see the future.
    at = lambda on, name: snap.sort(on).join_asof(  # noqa: E731
        prices.rename({"ts": f"{name}_ts", "p": name}), left_on=on, right_on=f"{name}_ts", by="market_id", strategy="backward"
    ).select("market_id", name, f"{name}_ts")
    snap = snap.join(at("t", "price"), on="market_id").join(at("t_week_ago", "price_week_ago"), on="market_id", how="left")

    # 30-day volatility of daily log-odds moves, from prices strictly inside the window.
    vol = (
        prices.join(snap.select("market_id", "t"), on="market_id")
        .filter((pl.col("ts") <= pl.col("t")) & (pl.col("ts") > pl.col("t") - pl.duration(days=30)))
        .sort("market_id", "ts")
        .with_columns(logit("p").diff().over("market_id").alias("dlogit"))
        .group_by("market_id")
        .agg(pl.col("dlogit").std().alias("vol_30d"), pl.len().alias("days_traded_30d"))
    )

    return (
        snap.join(vol, on="market_id", how="left")
        .filter(pl.col("price").is_not_null() & (pl.col("t") - pl.col("price_ts") <= STALE))
        .with_columns(
            logit("price").alias("price_logit"),
            (pl.col("price") - pl.col("price_week_ago")).alias("momentum_7d"),
            ((pl.col("t") - pl.col("created_at")).dt.total_hours() / 24).alias("days_open"),
            ((pl.col("scheduled_end") - pl.col("t")).dt.total_hours() / 24).alias("days_left"),
        )
        .drop("t_week_ago", "price_ts", "price_week_ago", "price_week_ago_ts", "created_at", "scheduled_end",
              "resolved_at", "volume", strict=False)  # volume is a lifetime total: not point-in-time
    )


if __name__ == "__main__":
    main()
