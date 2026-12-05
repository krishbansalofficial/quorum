"""Distil Claude's stance labels into a small local model: DistilRoBERTa on (question, headline) pairs.

Reads ml/data/stance_labels.parquet (stance/label.py). Split by event, so test questions are unseen. Reports
agreement with the teacher (macro F1) for a TF-IDF baseline and the fine-tuned model, plus CPU throughput.
Writes ml/reports/stance.json; the model goes to ml/models/stance/ (git-ignored: ~330 MB).

  uv run --group stance python stance/train_stance.py
"""

import json
import time
from pathlib import Path

import numpy as np
import polars as pl
import torch
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import classification_report, f1_score
from sklearn.model_selection import GroupShuffleSplit
from transformers import AutoModelForSequenceClassification, AutoTokenizer

ROOT = Path(__file__).resolve().parent.parent
LABELS = ["yes", "no", "neutral", "off"]
BASE = "distilroberta-base"
EPOCHS, BATCH, LR, MAX_LEN = 3, 16, 3e-5, 96


def batches(tok, q, h, y=None, shuffle=False, seed=0):
    idx = np.random.default_rng(seed).permutation(len(q)) if shuffle else np.arange(len(q))
    for i in range(0, len(idx), BATCH):
        j = idx[i:i + BATCH]
        enc = tok([q[k] for k in j], [h[k] for k in j], truncation=True, max_length=MAX_LEN, padding=True, return_tensors="pt")
        yield enc, (torch.tensor(y[j]) if y is not None else None)


def main() -> None:
    df = pl.read_parquet(ROOT / "data" / "stance_labels.parquet")
    y = np.array([LABELS.index(lab) for lab in df["label"]])
    tr, te = next(GroupShuffleSplit(n_splits=1, test_size=0.2, random_state=0).split(df, y, df["event_id"]))
    q, h = df["question"].to_list(), df["headline"].to_list()
    qtr, htr, qte, hte = [q[i] for i in tr], [h[i] for i in tr], [q[i] for i in te], [h[i] for i in te]
    print(f"train {len(tr)} pairs · test {len(te)} pairs on unseen events")

    # Baseline: bag of words over question + headline.
    vec = TfidfVectorizer(ngram_range=(1, 2), min_df=2, sublinear_tf=True)
    joined = lambda qs, hs: [f"{a} || {b}" for a, b in zip(qs, hs)]  # noqa: E731
    lr = LogisticRegression(max_iter=2000, class_weight="balanced").fit(vec.fit_transform(joined(qtr, htr)), y[tr])
    p_base = lr.predict(vec.transform(joined(qte, hte)))

    torch.manual_seed(0)
    tok = AutoTokenizer.from_pretrained(BASE)
    model = AutoModelForSequenceClassification.from_pretrained(BASE, num_labels=len(LABELS))
    # Class weights: "off" dominates headline search results, and plain loss would learn to say "off".
    counts = np.bincount(y[tr], minlength=len(LABELS))
    loss_fn = torch.nn.CrossEntropyLoss(weight=torch.tensor(len(tr) / (len(LABELS) * np.maximum(counts, 1)), dtype=torch.float))
    opt = torch.optim.AdamW(model.parameters(), lr=LR)
    for epoch in range(EPOCHS):
        model.train()
        total = 0.0
        for enc, yb in batches(tok, qtr, htr, y[tr], shuffle=True, seed=epoch):
            loss = loss_fn(model(**enc).logits, yb)
            loss.backward()
            opt.step()
            opt.zero_grad()
            total += loss.item()
        print(f"  epoch {epoch + 1}: loss {total:.1f}")

    model.eval()
    start, preds = time.perf_counter(), []
    with torch.no_grad():
        for enc, _ in batches(tok, qte, hte):
            preds += model(**enc).logits.argmax(-1).tolist()
    per_1k = (time.perf_counter() - start) / len(te) * 1000
    p_model = np.array(preds)

    report = {
        "n_train": len(tr), "n_test": len(te), "label_counts": dict(zip(LABELS, map(int, np.bincount(y, minlength=4)))),
        "macro_f1": {"tfidf_logistic": f1_score(y[te], p_base, average="macro"), BASE: f1_score(y[te], p_model, average="macro")},
        "accuracy": {"tfidf_logistic": float((p_base == y[te]).mean()), BASE: float((p_model == y[te]).mean())},
        "cpu_seconds_per_1k_pairs": per_1k,
    }
    print(classification_report(y[te], p_model, target_names=LABELS, digits=3, zero_division=0))
    print(json.dumps(report, indent=2))
    (ROOT / "reports").mkdir(exist_ok=True)
    (ROOT / "reports" / "stance.json").write_text(json.dumps(report, indent=2))
    out = ROOT / "models" / "stance"
    model.save_pretrained(out)
    tok.save_pretrained(out)


if __name__ == "__main__":
    main()
