"""Which headlines are about the market at all? Embeddings vs the app's keyword matching.

Ground truth comes free from the teacher labels: "off" means off-topic. Scores each question/headline pair by
(a) the keyword overlap that lib/providers.ts relevance() uses today and (b) cosine similarity of
sentence embeddings (all-MiniLM-L6-v2), and compares them by ROC-AUC and precision@3 per market.
Writes ml/reports/retrieval.json.

  uv run --group stance python stance/retrieval.py
"""

import json
import re
import unicodedata
from pathlib import Path

import polars as pl
from sentence_transformers import SentenceTransformer
from sklearn.metrics import roc_auc_score

ROOT = Path(__file__).resolve().parent.parent
# Port of lib/providers.ts searchTerms/relevance, so the baseline is exactly what the app does.
STOP = set("a an and are be been by can could do does for from has have how if in into is it its of on or the this to was what when where which who will with would".split())


def words(s: str) -> list[str]:
    s = unicodedata.normalize("NFKD", s.lower())
    return [w for w in re.sub(r"[^a-z0-9 ]+", " ", s).split() if w]


def relevance(question: str, text: str) -> float:
    terms = list(dict.fromkeys(w for w in words(question) if w not in STOP))[:8]
    tokens = words(text)
    hit = lambda t: any(w == t if len(t) <= 3 else w.startswith(t[:5]) for w in tokens)  # noqa: E731
    return sum(map(hit, terms)) / len(terms) if terms else 0.0


def precision_at(df: pl.DataFrame, score: str, k: int = 3) -> float:
    """Of each market's top-k headlines by this score, the share that are on-topic."""
    top = df.sort(score, descending=True).group_by("market_id", maintain_order=True).head(k)
    return float(top["on_topic"].mean())


def main() -> None:
    df = pl.read_parquet(ROOT / "data" / "stance_labels.parquet").with_columns((pl.col("label") != "off").alias("on_topic"))
    model = SentenceTransformer("all-MiniLM-L6-v2")
    qv = model.encode(df["question"].to_list(), normalize_embeddings=True, batch_size=64)
    hv = model.encode(df["headline"].to_list(), normalize_embeddings=True, batch_size=64)
    df = df.with_columns(
        pl.Series("embedding", (qv * hv).sum(1)),
        pl.Series("keyword", [relevance(q, h) for q, h in zip(df["question"], df["headline"])]),
    )
    y = df["on_topic"].to_numpy()
    report = {"pairs": df.height, "markets": df["market_id"].n_unique(), "on_topic_rate": float(y.mean())}
    for s in ("keyword", "embedding"):
        report[s] = {"roc_auc": float(roc_auc_score(y, df[s].to_numpy())), "precision_at_3": precision_at(df, s)}
    print(json.dumps(report, indent=2))
    (ROOT / "reports" / "retrieval.json").write_text(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
