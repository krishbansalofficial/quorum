"""Open markets in the training schema, for serving (serve/app.py) and drift checks (monitor/drift.py)."""

import json
from datetime import datetime

import polars as pl

from fetch_resolved import GAMMA, KALSHI, KALSHI_CATEGORIES, categorise, get, ks_history, pm_history, ts, worth_debating


def live_market(market_id: str, now: datetime) -> tuple[pl.DataFrame, pl.DataFrame]:
    """One open market as a snapshot row (t = now) plus its daily price history."""
    if market_id.startswith("pm-"):
        g = get(f"{GAMMA}/markets/{market_id[3:]}")
        row = {"market_id": market_id, "platform": "Polymarket", "category": categorise(g["question"]),
               "created_at": ts(g.get("createdAt")), "scheduled_end": ts(g.get("endDate"))}
        history = pm_history({"market_id": market_id, "_token": json.loads(g["clobTokenIds"])[0]})
    else:
        m = get(f"{KALSHI}/markets/{market_id[3:]}")["market"]
        e = get(f"{KALSHI}/events/{m['event_ticker']}")["event"]
        row = {"market_id": market_id, "platform": "Kalshi",
               "category": KALSHI_CATEGORIES.get(e.get("category"), categorise(e.get("title", ""))),
               "created_at": ts(m.get("open_time")),
               "scheduled_end": ts(m.get("close_time"))}  # still open, so close_time hasn't moved: it is the schedule
        history = ks_history({**row, "_series": e["series_ticker"], "resolved_at": now})
    snap = pl.DataFrame([{**row, "t": now}]).with_columns(pl.col("t", "created_at", "scheduled_end").cast(pl.Datetime("us", "UTC")))
    prices = pl.DataFrame(history, schema=["market_id", "ts", "p"], orient="row").with_columns(
        pl.from_epoch("ts", time_unit="s").dt.replace_time_zone("UTC")
    )
    return snap, prices


def open_market_ids(now: datetime, n: int = 60, min_days: int = 3, max_days: int = 14) -> list[str]:
    """The busiest open markets closing in min_days..max_days: the horizon the model was trained at (7 days out),
    so a drift check compares like with like. Same filters as training."""
    lo, hi = now.timestamp() + min_days * 86400, now.timestamp() + max_days * 86400
    iso = lambda s: datetime.fromtimestamp(s, now.tzinfo).strftime("%Y-%m-%dT%H:%M:%SZ")  # noqa: E731
    pm = get(f"{GAMMA}/markets?active=true&closed=false&order=volume1wk&ascending=false&limit=100"
             f"&end_date_min={iso(lo)}&end_date_max={iso(hi)}")
    seen, ids = set(), []
    for g in pm:  # one market per event: a 30-outcome ladder is one data point, not 30
        event = (g.get("events") or [{}])[0].get("id") or g["id"]
        if not g.get("sportsMarketType") and worth_debating(g.get("question", "")) and event not in seen:
            seen.add(event)
            ids.append(f"pm-{g['id']}")
    ids = ids[:n]
    # Events, not /markets: only events carry the category that keeps games and crypto out, as in training.
    events = get(f"{KALSHI}/events?status=open&with_nested_markets=true&limit=200&min_close_ts={int(lo)}")["events"]
    ks = sorted(((float(m.get("volume_fp") or 0), m["ticker"]) for e in events
                 if e.get("category") not in ("Sports", "Crypto") and worth_debating(e.get("title", ""))
                 for m in e.get("markets") or []
                 if m.get("market_type") == "binary" and (c := ts(m.get("close_time"))) and lo <= c.timestamp() <= hi),
                reverse=True)
    return ids + [f"ks-{t}" for _, t in ks[:n]]
