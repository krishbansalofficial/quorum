# Market Consensus

**A multi-agent consensus framework for prediction markets.** CS 4094 Capstone, Fall 2026.

Casual Polymarket/Kalshi users get a short, readable debate between specialized AI agents. That debate ends in one weighted, confidence-scored call they can sanity-check before placing a bet.

> **Milestone build:** this version runs on a scripted mock engine with curated demo markets. No API keys are used at this point. The debate structure, cross-examination, revision rule and weighted consensus are real. Only the argument text is scripted.

## Quick start

```bash
npm install
cp .env.example .env.local   # optional — defaults to mock mode
npm run dev                  # http://localhost:3000
```

## Architecture

```
app/
  page.tsx                 Discover feed
  markets/[id]/page.tsx    Market detail (verdict, crowd, history, signals, debate)
  following/page.tsx       Pro: follow subreddits / X accounts, see what they're saying
  how-it-works/page.tsx    Method page
  api/markets              GET  feed + baseline consensus
  api/debate/[id]          POST streams the debate as Server-Sent Events
lib/
  engine.ts                Debate rounds, revision rule, weighted aggregation, confidence
  agents.ts                Agent roster + consensus weights
  markets.ts               Demo markets + scripted agent takes   (→ replace with Polymarket/Kalshi)
  sources.ts               Followed sources + sample posts       (→ replace with Reddit/X ingestion)
  llm.ts                   LLM provider layer (mock | anthropic) with automatic fallback to mock
  providers.ts             Integration points for live data
components/                UI (MarketDetail = streaming debate room)
```

**Consensus math: TBD**
Current elementary framework:
- Final call = Σ wᵢ·pᵢ over each agent's revised probability.
- Weights: Quant 30, News 25, Domain 25, Risk 20, Scout 15. They are renormalised over the agents taking part.
- In round 3, a challenged agent moves 40% of the way toward the group mean (30% when Scout is the challenger).
- Confidence = 0.95 − 3.2·σ, clamped to [45%, 93%], so the call is less confident when the agents disagree.

## Turning on a real LLM

Set the following in `.env.local`:

```
LLM_PROVIDER=anthropic
ANTHROPIC_API_KEY=sk-ant-...
ANTHROPIC_MODEL=claude-haiku-5-5
```

Each specialist then writes its own opening read. In a second pass it reads everyone's openings and picks whom to challenge. Any API failure falls back to the scripted takes, so a live demo can't break.

## Roadmap

- [ ] Live markets from the Polymarket Gamma API and the Kalshi v2 API
- [ ] Live Reddit ingestion for Following (public JSON API); X ingestion (paid API, which is why Following is a Pro feature)
- [ ] News retrieval for Mara; order-book depth for Quinn
- [ ] Accounts + saved follows (currently stored in the browser)
- [ ] Calibration tracking: compare committee calls against resolved outcomes


