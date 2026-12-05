# Quorum

**Prediction markets, debated: a multi-agent consensus framework for prediction markets.** (Formerly Market Consensus; the repository keeps its old name.) CS 4094 Capstone, Fall 2026.

Casual Polymarket/Kalshi users get a short, readable debate between specialized AI agents. That debate ends in one weighted, confidence-scored call they can sanity-check before placing a bet.

> **Current build:** the feed shows the top live Polymarket and Kalshi markets (public APIs, no key) followed by six curated demo markets. Demo markets debate on scripted arguments with no API key. Live markets have no scripted arguments, so their debate needs `LLM_PROVIDER=anthropic`. The debate structure, cross-examination, revision rule and weighted consensus are the same for both.

## Quick start

```bash
npm install
cp .env.example .env.local   # optional — defaults to mock mode
npm run dev                  # http://localhost:3000
```

## Calibration database

Calibration calls are stored in Vercel Postgres, which uses Neon-backed databases for new projects:

1. Create a Postgres database from the Vercel project or Vercel Marketplace.
2. Copy its connection string into `.env.local` as `DATABASE_URL`.
3. Run [`scripts/db/schema.sql`](./scripts/db/schema.sql) in the database's SQL editor. It is safe to re-run, and must be re-run after it changes (it adds new columns to an existing table).
4. Restart the app and run a live-market debate. The call will be inserted into `calibration_calls`, with the model, the confidence score and each agent's opening and revised numbers, argument and challenge (`agents`, JSON).

The `/calibration` page reads the stored calls and checks Polymarket/Kalshi for outcomes when calculating scores. Keep `DATABASE_URL` private and do not commit `.env.local`.

## Architecture

```
app/
  page.tsx                 Discover feed
  markets/[id]/page.tsx    Market detail (verdict, crowd, history, signals, debate)
  following/page.tsx       Pro: follow subreddits, Substack newsletters, and Bluesky accounts
  how-it-works/page.tsx    Method page
  calibration/page.tsx     Track record: committee vs crowd on resolved markets
  api/markets              GET  feed + baseline consensus
  api/debate/[id]          POST streams the debate as Server-Sent Events
lib/
  engine.ts                Debate rounds, revision rule, weighted aggregation, confidence
  agents.ts                Agent roster + consensus weights
  markets.ts               Demo markets + scripted agent takes
  sources.ts               Followed-source parsing, suggestions, and demo posts
  llm.ts                   LLM provider layer (mock | anthropic)
  providers.ts             Live data: Polymarket + Kalshi markets, order books, price history, resolutions; Google News headlines
  auth.ts                  Accounts: scrypt passwords, DB sessions, per-user follows and Pro
  ratelimit.ts             Per-user/IP hourly + site-wide daily debate caps (Postgres)
  reddit.ts                Real subreddit posts for Scout (OAuth search, RSS fallback; cached with backoff) — self-check: npm run check
  substack.ts              Newsletter posts for Scout, matched to markets by keywords
  bluesky.ts               Recent posts from followed Bluesky accounts, matched to markets
  calibration.ts           Logs live committee calls, scores them once markets resolve
components/                UI (MarketDetail = streaming debate room)
```

**Consensus math**
- The agents' revised probabilities are combined with weighted logarithmic opinion pooling: average their log-odds using their weights, then convert back to a probability. Starting weights for the four core agents are Gilbert 30%, Ida 25%, Barbara 25%, and Glenn 20%.
- On live markets, core-agent weights are learned from inverse Brier scores on resolved calls and blended with their starting weights as if those priors were worth 20 resolved calls. With no resolved calls, the starting weights apply. Scout's estimate depends on each Pro user's followed sources, so it has no shared track record; `/calibration` shows the learned core weights.
- The committee estimate is then combined with the live market's implied probability (the crowd anchor), again using log-odds pooling. The crowd starts with 50% of the weight. Its weight is learned by comparing the core committee's pre-anchor estimate with the crowd on resolved calls, and is shrunk toward the 50% prior as if it were worth 20 resolved calls. With no resolved calls, the crowd and committee count equally.
- Probabilities are clamped to 1–99% before converting to log-odds. In round 3, a challenged agent moves 40% of the way toward the group mean (30% when Scout is the challenger).
- Confidence = 0.95 − 0.8 × σ of agents' log-odds, clamped to 45–93%. This is an agreement heuristic, not the probability that the final call is correct.

## Turning on a real LLM

Set the following in `.env.local`:

```
LLM_PROVIDER=anthropic
ANTHROPIC_API_KEY=sk-ant-...
ANTHROPIC_MODEL=claude-haiku-5-5
```

Each specialist then writes its own opening read. In a second pass it reads everyone's openings and picks whom to challenge. On live markets the specialists also read the order book and recent headlines first.

On an API failure, demo markets fall back to their scripted takes, so a demo can't break. Live markets show the error instead, because they have no scripted takes.

## ML pipeline (`ml/`)

A Python pipeline that learns from every resolved Polymarket and Kalshi market, separate from the app (`cd ml`, uses [uv](https://docs.astral.sh/uv/)):

```bash
uv run python ingest/fetch_resolved.py   # resolved markets + daily price histories → ml/data/*.parquet
uv run python features/build.py          # point-in-time features, snapshot 7 days before the scheduled close
uv run python train/train.py             # 4 models vs the crowd, MLflow tracking, gated promotion
uv run uvicorn serve.app:app             # POST /predict {"market_id": "pm-…" | "ks-…"}; also builds as a Docker image
uv run python monitor/drift.py           # PSI drift: today's open markets vs the training snapshots
uv run pytest tests                      # leakage rules, splits, metrics, stacking
```

- **No leakage by construction.** Features are as-of joins on prices at or before the snapshot. Lifetime volume is excluded because it isn't point-in-time. Snapshots anchor on the scheduled close, never the actual one: an early close is evidence of YES. Train/test splits keep whole events together and put the later events in test. Training and serving share one feature function (`make_features`), so the two can't skew.
- **Honest evaluation.** Brier score, log loss and ECE, with 95% intervals from a paired bootstrap that resamples whole events. Candidates are ranked by forward-chaining CV. A model is promoted only if it isn't significantly worse than the crowd and beats the model currently served. Results: `ml/reports/results.json`, `ml/reports/reliability.png`.
- **Finding so far** (3,676 markets, 1,320 events): 7 days out, no price-history model beats the market price. The recalibrated crowd ties it, and LightGBM is significantly worse. Markets are hard to beat on their own price history, which is why the committee reads news, rules and order books instead.
- **In the app:** set `ML_URL` and Gilbert reads the served model's probability as one more prior.
- **Learned aggregation:** `train/stacking.py` fits a logistic regression on the agents' log-odds from logged calls (needs `DATABASE_URL` and 30+ resolved calls).
- **Automation:** `.github/workflows/` runs CI on every push, a weekly retrain with promotion gate and drift check, and a daily forward test (needs the `DATABASE_URL` and `ANTHROPIC_API_KEY` secrets).

## Roadmap

- [x] Live markets from the Polymarket Gamma API and the Kalshi v2 API (top non-sports events)
- [x] News headlines for Ida; order-book depth for Gilbert (live markets)
- [x] 30-day crowd price history for live markets (Polymarket CLOB, Kalshi candlesticks)
- [x] Real Reddit posts for Scout on live markets (app-only OAuth via REDDIT_CLIENT_ID/SECRET; falls back to public search RSS)
- [x] Reddit RSS caching, request deduplication, retry backoff and `Retry-After` handling
- [x] Calibration tracking at `/calibration`: committee vs crowd Brier scores on resolved markets
- [x] Calibration calls stored in Vercel Postgres / Neon
- [x] Substack newsletters for Scout (public `/feed` RSS of any newsletter, e.g. `natesilver.net`)
- [x] Bluesky accounts for Scout (recent public posts from followed accounts, matched to the market question)
- [x] Stance detection for real Reddit, Substack, and Bluesky posts (one Claude call labels them yes / no / neutral and drops off-topic ones)
- [x] Dropped X: no free API, and Reddit + Substack cover Scout's sources
- [x] Debate ablation on `/calibration`: openings average vs post-debate average vs committee vs crowd vs each agent
- [x] Forward test: `npm run forward-test` debates live markets resolving this year and logs each call (`--by YYYY-MM-DD` for a nearer cutoff; one market per event)
- [x] Accounts + saved follows (email + password, Postgres sessions); Pro unlocked by a shared `PRO_CODE`
- [x] Public-demo safety: debate rate limits, login/sign-up/Pro-code rate limits, security headers
- [x] Consensus weights learned from resolved markets (shrunk toward the starting weights)
