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
  following/page.tsx       Pro: follow subreddits / Substack newsletters, see what they're saying
  how-it-works/page.tsx    Method page
  calibration/page.tsx     Track record: committee vs crowd on resolved markets
  api/markets              GET  feed + baseline consensus
  api/debate/[id]          POST streams the debate as Server-Sent Events
lib/
  engine.ts                Debate rounds, revision rule, weighted aggregation, confidence
  agents.ts                Agent roster + consensus weights
  markets.ts               Demo markets + scripted agent takes
  sources.ts               Followed sources + sample posts       (demo markets; live markets use reddit.ts / substack.ts)
  llm.ts                   LLM provider layer (mock | anthropic)
  providers.ts             Live data: Polymarket + Kalshi markets, order books, price history, resolutions; Google News headlines
  auth.ts                  Accounts: scrypt passwords, DB sessions, per-user follows and Pro
  ratelimit.ts             Per-user/IP hourly + site-wide daily debate caps (Postgres)
  reddit.ts                Real subreddit posts for Scout (OAuth search, RSS fallback; cached with backoff) — self-check: npm run check
  substack.ts              Real newsletter posts for Scout (each newsletter's /feed, matched by keywords)
  calibration.ts           Logs live committee calls, scores them once markets resolve
components/                UI (MarketDetail = streaming debate room)
```

**Consensus math**
- Final call = Σ wᵢ·pᵢ over each agent's revised probability.
- Starting weights: Quant 30, News 25, Domain 25, Risk 20, Scout 15. They are renormalised over the agents taking part.
- On live markets the four core weights are learned from the track record (`learnWeights` in `lib/calibration.ts`): each agent's weight ∝ 1 / its Brier score on resolved markets, blended with the starting weights as if those were worth 20 resolved markets. With no resolved markets the weights are exactly the starting ones. Scout keeps 15%: its number depends on each viewer's sources, so it has no shared record. `/calibration` shows the current weights.
- In round 3, a challenged agent moves 40% of the way toward the group mean (30% when Scout is the challenger).
- Confidence = 0.95 − 3.2·σ, clamped to [45%, 93%], so the call is less confident when the agents disagree.

## Turning on a real LLM

Set the following in `.env.local`:

```
LLM_PROVIDER=anthropic
ANTHROPIC_API_KEY=sk-ant-...
ANTHROPIC_MODEL=claude-haiku-5-5
```

Each specialist then writes its own opening read. In a second pass it reads everyone's openings and picks whom to challenge. On live markets the specialists also read the order book and recent headlines first.

On an API failure, demo markets fall back to their scripted takes, so a demo can't break. Live markets show the error instead, because they have no scripted takes.

## Roadmap

- [x] Live markets from the Polymarket Gamma API and the Kalshi v2 API (top non-sports events)
- [x] News headlines for Ida; order-book depth for Gilbert (live markets)
- [x] 30-day crowd price history for live markets (Polymarket CLOB, Kalshi candlesticks)
- [x] Real Reddit posts for Scout on live markets (app-only OAuth via REDDIT_CLIENT_ID/SECRET; falls back to public search RSS)
- [x] Reddit RSS caching, request deduplication, retry backoff and `Retry-After` handling
- [x] Calibration tracking at `/calibration`: committee vs crowd Brier scores on resolved markets
- [x] Calibration calls stored in Vercel Postgres / Neon
- [x] Substack newsletters for Scout (public `/feed` RSS of any newsletter, e.g. `natesilver.net`)
- [x] Stance detection for real Reddit and Substack posts (one Claude call labels them yes / no / neutral and drops off-topic ones)
- [x] Dropped X: no free API, and Reddit + Substack cover Scout's sources
- [x] Debate ablation on `/calibration`: openings average vs post-debate average vs committee vs crowd vs each agent
- [x] Forward test: `npm run forward-test` debates live markets resolving this year and logs each call (`--by YYYY-MM-DD` for a nearer cutoff; one market per event)
- [x] Accounts + saved follows (email + password, Postgres sessions); Pro unlocked by a shared `PRO_CODE`
- [x] Public-demo safety: debate rate limits, login/sign-up/Pro-code rate limits, security headers
- [x] Consensus weights learned from resolved markets (shrunk toward the starting weights)
