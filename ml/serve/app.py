"""Forecast API: the trained model's probability for a live Polymarket or Kalshi market.

Fetches the market with the same code as ingest/ and builds features with the same make_features() as training,
at t = now, so serving can't drift from what the model learned on (no train/serve skew).

  uv run uvicorn serve.app:app --port 8000
  curl -X POST localhost:8000/predict -H 'content-type: application/json' -d '{"market_id": "pm-2270330"}'
"""

import json
import os
import re
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

import joblib
from fastapi import FastAPI, Header, HTTPException
from pydantic import BaseModel

ROOT = Path(__file__).resolve().parent.parent
sys.path[:0] = [str(ROOT / "ingest"), str(ROOT / "features")]
from build import make_features  # noqa: E402
from live import live_market  # noqa: E402

# joblib unpickles: safe only because the file comes from train/train.py in this repo, never from a request.
MODEL = joblib.load(ROOT / "models" / "forecaster.joblib")
META = json.loads((ROOT / "models" / "forecaster.json").read_text())
ID = re.compile(r"^(pm-\d{1,12}|ks-[A-Z0-9][A-Z0-9.\-]{0,99})$", re.I)  # keeps ids off other API paths
CACHE_S, CACHE_MAX = 600, 1000
_cache: dict[str, tuple[float, dict]] = {}
TOKEN = os.environ.get("ML_TOKEN")  # when set, callers must send it: the only intended caller is lib/providers.ts

app = FastAPI(title="Quorum forecaster", version="0.1.0")


class PredictIn(BaseModel):
    market_id: str


@app.get("/health")
def health() -> dict:
    return {"ok": True, "model": META["model"], "test_brier": META["test_brier"], "mlflow_run_id": META["mlflow_run_id"]}


@app.post("/predict")
def predict(body: PredictIn, x_ml_token: str | None = Header(default=None)) -> dict:
    if TOKEN and x_ml_token != TOKEN:
        raise HTTPException(401, "missing or wrong X-ML-Token")
    if not ID.match(body.market_id):
        raise HTTPException(422, "market_id must look like pm-<digits> or ks-<TICKER>")
    hit = _cache.get(body.market_id)
    if hit and time.time() - hit[0] < CACHE_S:
        return hit[1]
    try:
        snap, prices = live_market(body.market_id, datetime.now(timezone.utc))
    except Exception as err:  # noqa: BLE001 — upstream API trouble is the caller's 502, not our 500
        raise HTTPException(502, f"could not load {body.market_id}: {err}") from err
    feats = make_features(snap, prices)
    if feats.is_empty():
        raise HTTPException(409, "no recent price history: the model only forecasts markets that are trading")
    row = feats.select(META["features"]).to_pandas()
    out = {
        "market_id": body.market_id,
        "probability": float(MODEL.predict_proba(row)[0, 1]),
        "crowd": float(feats["price"][0]),
        "model": META["model"],
        "features": {k: (None if v != v else v) for k, v in row.iloc[0].to_dict().items()},  # NaN → null
    }
    if len(_cache) >= CACHE_MAX:  # bounded: drop expired entries, then the oldest
        now = time.time()
        for k in [k for k, (t, _) in _cache.items() if now - t >= CACHE_S]:
            del _cache[k]
        while len(_cache) >= CACHE_MAX:
            del _cache[next(iter(_cache))]
    _cache[body.market_id] = (time.time(), out)
    return out
