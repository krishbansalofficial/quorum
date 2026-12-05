"""Teacher labels for distillation: Claude tags (market question, news headline) pairs.

Same task as lib/llm.ts labelStances: does the text point to YES, NO, neither (neutral), or is it off-topic (off)?
Headlines come from Google News RSS for the resolved markets in ml/data/features.parquet, one market per event.
Writes ml/data/stance_labels.parquet. Costs about a cent per 25 markets on Haiku.

  uv run python stance/label.py --markets 250
"""

import argparse
import json
import os
import re
import sys
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from html import unescape
from pathlib import Path

import polars as pl

ROOT = Path(__file__).resolve().parent.parent
sys.path[:0] = [str(ROOT / "train")]
from stacking import load_env  # noqa: E402

LABELS = ["yes", "no", "neutral", "off"]
PROMPT = """Prediction market question: {question}

For each numbered news headline, label what it says about this question resolving YES:
- yes: evidence it will resolve YES
- no: evidence it will resolve NO
- neutral: about this question, but no lean either way
- off: not about this question

{headlines}

Reply with only a JSON array of {n} labels in order, e.g. ["no","off",...]."""


def headlines(question: str, n: int = 10) -> list[str]:
    q = re.sub(r"[^\w\s$%.-]", " ", question)[:200]
    url = f"https://news.google.com/rss/search?q={urllib.parse.quote(q)}&hl=en-US&gl=US&ceid=US:en"
    with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "quorum-ml/0.1"}), timeout=20) as r:
        xml = r.read().decode("utf-8", "replace")
    titles = [unescape(re.sub(r"<!\[CDATA\[|\]\]>", "", t)) for t in re.findall(r"<item>.*?<title>(.*?)</title>", xml, re.S)]
    return [re.sub(r" - [^-]+$", "", t).strip() for t in titles][:n]  # drop Google's " - Source" suffix


def claude(prompt: str) -> str:
    # Thinking off: a 4-way label needs no reasoning, and thinking spent the whole token budget before any text.
    body = json.dumps({"model": os.environ.get("ANTHROPIC_MODEL", "claude-haiku-5-5"), "max_tokens": 300,
                       "thinking": {"type": "disabled"},
                       "messages": [{"role": "user", "content": prompt}]}).encode()
    req = urllib.request.Request("https://api.anthropic.com/v1/messages", data=body, headers={
        "x-api-key": os.environ["ANTHROPIC_API_KEY"], "anthropic-version": "2023-06-01", "content-type": "application/json"})
    with urllib.request.urlopen(req, timeout=60) as r:
        return next(b["text"] for b in json.load(r)["content"] if b.get("type") == "text")  # skip non-text blocks


def label_market(row: dict) -> list[dict]:
    try:
        hs = headlines(row["question"])
        if not hs:
            return []
        listing = "\n".join(f"{i + 1}. {h}" for i, h in enumerate(hs))
        text = claude(PROMPT.format(question=row["question"], headlines=listing, n=len(hs)))
        labels = json.loads(text[text.index("["): text.rindex("]") + 1])
    except Exception as err:  # noqa: BLE001 — skip the market, keep the run
        print(f"  skipped {row['market_id']}: {err}")
        return []
    if len(labels) != len(hs) or any(lab not in LABELS for lab in labels):
        return []  # a malformed answer is dropped whole rather than guessed at
    return [{"market_id": row["market_id"], "event_id": row["event_id"], "question": row["question"], "headline": h, "label": lab}
            for h, lab in zip(hs, labels)]


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--markets", type=int, default=250)
    args = ap.parse_args()
    load_env()
    markets = (pl.read_parquet(ROOT / "data" / "features.parquet").unique("event_id", keep="first", maintain_order=True)
               .sample(fraction=1.0, shuffle=True, seed=0).head(args.markets))
    with ThreadPoolExecutor(4) as pool:
        rows = [r for batch in pool.map(label_market, markets.iter_rows(named=True)) for r in batch]
    df = pl.DataFrame(rows)
    df.write_parquet(ROOT / "data" / "stance_labels.parquet")
    print(f"{df.height} labelled pairs from {df['market_id'].n_unique()} markets")
    print(df["label"].value_counts().sort("label"))


if __name__ == "__main__":
    main()
