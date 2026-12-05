"""Fetch resolved Polymarket and Kalshi markets and their daily YES-price histories.

Writes (under ml/data/, which git ignores):
  markets.parquet  one row per resolved binary market, with its outcome (1 = YES)
  prices.parquet   one row per market per day: market_id, ts, p

Public APIs, no keys. A quick smoke run, then a full one:
  uv run python ingest/fetch_resolved.py --pm-pages 1 --ks-pages 1
  uv run python ingest/fetch_resolved.py --since 2025-01-01 --pm-pages 40 --ks-pages 40
"""

import argparse
import json
import re
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from pathlib import Path

import polars as pl

GAMMA = "https://gamma-api.polymarket.com"
CLOB = "https://clob.polymarket.com"
KALSHI = "https://api.elections.kalshi.com/trade-api/v2"
OUT = Path(__file__).resolve().parent.parent / "data"
MIN_VOLUME = 10_000  # dollars (Kalshi contracts pay $1, so contracts ≈ dollars); thinner markets are noise

# Same filters as lib/providers.ts: games, crypto paths and price lines have nothing to forecast from.
SPORTS = re.compile(r"\b(vs\.?|o/u|spread|nfl|nba|mlb|nhl|ncaa|premier league|champions league|uefa|ufc|grand prix|exact score|college football|regular season|esports?|counter-strike|league of legends|world series|super bowl)\b", re.I)
CRYPTO = re.compile(r"\b(bitcoin|btc|ethereum|eth|solana|xrp|dogecoin)\b", re.I)
PRICE_LINE = re.compile(r"\b(above|below|over|under|at least|dip to|reach) \$[\d,.]+|\$[\d,.]+ or (higher|lower|more|less)\b", re.I)
CATEGORY_RULES = [
    ("Politics", r"\b(elections?|president|presidential|senate|house|congress|nominee|nomination|primary|trump|vote|governor|party|republican|democratic|speaker|prime minister)\b"),
    ("Economy", r"\b(fed|rates?|inflation|recession|gdp|cpi|tariffs?|oil|bitcoin|stocks?|unemployment)\b"),
    ("Technology", r"\b(ai|openai|apple|google|nvidia|tesla|chips?|spacex)\b"),
    ("Climate", r"\b(climate|temperature|hurricane|earthquake|hottest)\b"),
    ("Culture", r"\b(movie|oscars?|grammys?|album|gta|box office|super bowl)\b"),
]
KALSHI_CATEGORIES = {
    "Politics": "Politics", "Elections": "Politics", "Economics": "Economy", "Financials": "Economy",
    "Companies": "Economy", "Climate and Weather": "Climate", "Science and Technology": "Technology",
    "Entertainment": "Culture", "World": "World",
}


def worth_debating(q: str) -> bool:
    return not (SPORTS.search(q) or CRYPTO.search(q) or PRICE_LINE.search(q))


def categorise(q: str) -> str:
    return next((name for name, rx in CATEGORY_RULES if re.search(rx, q, re.I)), "World")


def ts(s: str | None) -> datetime | None:
    try:
        return datetime.fromisoformat(s.replace("Z", "+00:00")) if s else None
    except ValueError:
        return None


def get(url: str, tries: int = 5):
    """GET JSON, backing off on rate limits, server errors and timeouts."""
    for i in range(tries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "quorum-ml/0.1"})
            with urllib.request.urlopen(req, timeout=30) as r:
                return json.load(r)
        except urllib.error.HTTPError as e:
            if e.code != 429 and e.code < 500:
                raise
        except (urllib.error.URLError, TimeoutError):
            pass
        time.sleep(2**i)
    raise RuntimeError(f"gave up after {tries} tries: {url}")


# ---------- Polymarket ----------

def pm_row(g: dict) -> dict | None:
    if g.get("sportsMarketType") or not worth_debating(g.get("question", "")):
        return None
    try:
        yes, no = (float(x) for x in json.loads(g["outcomePrices"]))
        token = json.loads(g["clobTokenIds"])[0]
    except (KeyError, ValueError, TypeError, IndexError):
        return None
    # Resolved markets pay exactly 1/0. Anything else is unsettled, voided or a 50-50 split.
    if {yes, no} != {0.0, 1.0} or float(g.get("volumeNum") or 0) < MIN_VOLUME:
        return None
    event = (g.get("events") or [{}])[0].get("id") or g["id"]
    return {
        "market_id": f"pm-{g['id']}",
        "platform": "Polymarket",
        "event_id": f"pm-{event}",  # strike ladders share an event: split train/test by this, not by market
        "question": g["question"],
        "category": categorise(g["question"]),
        "created_at": ts(g.get("createdAt")),
        "scheduled_end": ts(g.get("endDate")),
        "resolved_at": ts(g.get("closedTime")),
        "volume": float(g["volumeNum"]),  # lifetime total: NOT point-in-time, don't use as a feature
        "outcome": int(yes),
        "_token": token,
    }


def polymarket(since: str, pages: int) -> list[dict]:
    # Keyset pagination: the plain /markets endpoint refuses offsets past ~2,000.
    rows, cursor = [], ""
    for _ in range(pages):
        d = get(f"{GAMMA}/markets/keyset?closed=true&order=volumeNum&ascending=false&end_date_min={since}T00:00:00Z&limit=100"
                + (f"&after_cursor={cursor}" if cursor else ""))
        rows += filter(None, map(pm_row, d.get("markets") or []))
        cursor = d.get("next_cursor")
        if not cursor:
            break
    return rows


def pm_history(m: dict) -> list[tuple]:
    d = get(f"{CLOB}/prices-history?market={m['_token']}&interval=max&fidelity=1440")
    return [(m["market_id"], h["t"], h["p"]) for h in d.get("history", []) if h.get("p") is not None]


# ---------- Kalshi ----------

def kalshi(since: str, pages: int) -> list[dict]:
    cutoff = datetime.fromisoformat(f"{since}T00:00:00+00:00")
    rows, cursor = [], ""
    for _ in range(pages):
        d = get(f"{KALSHI}/events?status=settled&with_nested_markets=true&limit=200" + (f"&cursor={cursor}" if cursor else ""))
        for e in d.get("events", []):
            if e.get("category") in ("Sports", "Crypto") or not worth_debating(e.get("title", "")):
                continue
            markets = e.get("markets") or []
            for m in markets:
                closes = ts(m.get("close_time"))
                if (m.get("market_type") != "binary" or m.get("result") not in ("yes", "no")
                        or float(m.get("volume_fp") or 0) < MIN_VOLUME or not closes or closes < cutoff):
                    continue
                # Same question wording as lib/providers.ts kalshiToMarket.
                single = len(markets) <= 1 or re.match(r"^will\b.*\?$", m["title"].strip(), re.I)
                question = m["title"] if single else f"{e['title'].rstrip('? ')} — {m.get('yes_sub_title', '')}?"
                rows.append({
                    "market_id": f"ks-{m['ticker']}",
                    "platform": "Kalshi",
                    "event_id": f"ks-{e['event_ticker']}",
                    "question": question,
                    "category": KALSHI_CATEGORIES.get(e.get("category"), categorise(e.get("title", ""))),
                    "created_at": ts(m.get("open_time")),
                    # ponytail: Kalshi has no field for the original schedule. close_time moves earlier when an event
                    # happens early, and latest_expiration_time is often a year-out fallback even for on-time closes
                    # (elections), so neither tells early from on-time. Snapshots anchor on the actual close: a "by
                    # <date>" market that resolved YES early is seen 7 days before the event, which a live forecaster
                    # couldn't time. It flatters crowd and model alike; Polymarket's endDate is a true schedule, so
                    # train.py reports it separately as the clean result. Upgrade: parse dates from Kalshi tickers.
                    "scheduled_end": closes,
                    "resolved_at": closes,  # trading stops here; settlement follows within minutes
                    "volume": float(m["volume_fp"]),
                    "outcome": int(m["result"] == "yes"),
                    "_series": e["series_ticker"],
                })
        cursor = d.get("cursor")
        if not cursor:
            break
    return rows


def ks_history(m: dict) -> list[tuple]:
    start = int(m["created_at"].timestamp()) if m["created_at"] else int(m["scheduled_end"].timestamp()) - 365 * 86400
    end = int(m["resolved_at"].timestamp()) + 86400
    ticker = m["market_id"].removeprefix("ks-")
    d = get(f"{KALSHI}/series/{m['_series']}/markets/{ticker}/candlesticks?start_ts={start}&end_ts={end}&period_interval=1440")
    out = []
    for c in d.get("candlesticks", []):
        # Same rule as lib/providers.ts: last trade, else the quote midpoint on days without a trade.
        close = (c.get("price") or {}).get("close_dollars")
        bid = float((c.get("yes_bid") or {}).get("close_dollars") or 0)
        ask = float((c.get("yes_ask") or {}).get("close_dollars") or 0)
        p = float(close) if close else (bid + ask) / 2 if bid > 0 and ask > 0 else None
        if p is not None:
            out.append((m["market_id"], c["end_period_ts"], p))
    return out


# ---------- main ----------

def histories(rows: list[dict], fetch, workers: int) -> tuple[list[tuple], int]:
    """Fetch every market's history in parallel; one market failing doesn't sink the run."""
    def safe(m):
        try:
            return fetch(m)
        except Exception as err:  # noqa: BLE001 — logged and counted, the rest carry on
            print(f"  history failed for {m['market_id']}: {err}")
            return None
    with ThreadPoolExecutor(workers) as pool:
        results = list(pool.map(safe, rows))
    return [p for r in results if r for p in r], sum(r is None for r in results)


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--since", default="2025-01-01", help="only markets ending on or after this date")
    ap.add_argument("--pm-pages", type=int, default=40, help="Polymarket pages of 100, highest volume first")
    ap.add_argument("--ks-pages", type=int, default=40, help="Kalshi pages of 200 settled events")
    args = ap.parse_args()

    pm = polymarket(args.since, args.pm_pages)
    print(f"Polymarket: {len(pm)} resolved markets")
    ks = kalshi(args.since, args.ks_pages)
    print(f"Kalshi: {len(ks)} resolved markets")

    pm_prices, pm_failed = histories(pm, pm_history, workers=8)
    ks_prices, ks_failed = histories(ks, ks_history, workers=4)  # Kalshi rate-limits harder
    print(f"Price points: {len(pm_prices) + len(ks_prices)} ({pm_failed + ks_failed} histories failed)")

    OUT.mkdir(parents=True, exist_ok=True)
    markets = pl.DataFrame([{k: v for k, v in r.items() if not k.startswith("_")} for r in pm + ks])
    prices = pl.DataFrame(pm_prices + ks_prices, schema=["market_id", "ts", "p"], orient="row").with_columns(
        pl.from_epoch("ts", time_unit="s").dt.replace_time_zone("UTC")
    )
    # A market with no price history can't be snapshotted, so it isn't in the dataset.
    markets = markets.filter(pl.col("market_id").is_in(prices["market_id"].unique().implode()))
    markets.write_parquet(OUT / "markets.parquet")
    prices.write_parquet(OUT / "prices.parquet")
    print(f"Wrote {markets.height} markets (YES rate {markets['outcome'].mean():.1%}) to {OUT}")


if __name__ == "__main__":
    main()
