import recalibration from "../ml/models/recalibration.json" with { type: "json" };
import { bookImbalance, impliedHazard, logit, logitVolatility, recencyWeight, sigmoid } from "./forecast";
import { getMarket, MARKETS } from "./markets";
import type { Category, Market, Quote } from "./types";

/**
 * Live data. Every source is public and needs no key:
 *  - Polymarket Gamma API: market list, prices, volume, end date, resolution.
 *  - Polymarket CLOB API: order book and daily price history.
 *  - Kalshi trade API v2: events, markets, order book, daily candlesticks, resolution.
 *  - Google News RSS: headlines, read by the News agent.
 * Each call fails soft, so a network blip shows the demo markets instead of an error.
 *
 * Reddit posts for Scout live in lib/reddit.ts.
 */

const GAMMA = "https://gamma-api.polymarket.com";
const CLOB = "https://clob.polymarket.com";
const KALSHI = "https://api.elections.kalshi.com/trade-api/v2";
const LIVE_PREFIX = "pm-";
const KALSHI_PREFIX = "ks-";
const POOL = 60; // ranked candidates kept per platform; the feed picks from these
const LIVE_PAGES = 3; // Gamma returns at most 100 markets a request
const FEED_SIZE = 18; // the top of the feed, across both platforms
const PER_CATEGORY = 4; // then topped up so every category tab has something in it

// Feed ranking. Near-certain markets ("Will Jesus return before 2027?" at 1%) have nothing to debate,
// so they're dropped; the rest are ranked by recent trading (damped, so one huge market can't swamp
// the feed) times how open the question still is.
const LONG_SHOT = 0.07;
const debatable = (p: number) => p >= LONG_SHOT && p <= 1 - LONG_SHOT;
/** 1 at a coin flip, 0 at certainty. */
const contested = (p: number) => 1 - Math.abs(p - 0.5) * 2;
/**
 * How much a debate adds, by time to close. Under a day the answer is usually in the news already; a year out
 * the price barely moves on news. The weeks-to-months middle is where reading the evidence pays.
 */
export function horizon(closes: string | undefined, now = Date.now()): number {
  if (!closes) return 0.7;
  const days = (new Date(closes).getTime() - now) / 864e5;
  if (!Number.isFinite(days) || days < 1) return 0.15;
  if (days < 3) return 0.5;
  if (days <= 120) return 1;
  if (days <= 365) return 0.8;
  return 0.6;
}
const feedScore = (p: number, recentVolume: number, closes?: string) =>
  Math.log10(1 + Math.max(0, recentVolume || 0)) * (0.1 + contested(p)) * horizon(closes);

// ponytail: keyword filters, as in scripts/forward-test.mjs. Games settle in hours and crypto price paths are
// near coin flips: there's nothing for the agents to read in either. Upgrade: each platform's tags.
const SPORTS = /\b(vs\.?|o\/u|spread|nfl|nba|mlb|nhl|ncaa|premier league|champions league|uefa|ufc|grand prix|exact score|college football|regular season|esports?|counter-strike|league of legends|world series|super bowl)\b/i;
const CRYPTO = /\b(bitcoin|btc|ethereum|eth|solana|xrp|dogecoin)\b/i;
// Price thresholds ("average H100 rental price above $3.10?", "close above $200?") are the same coin flip on a price path.
const PRICE_LINE = /\b(above|below|over|under|at least|dip to|reach) \$[\d,.]+|\$[\d,.]+ or (higher|lower|more|less)\b/i;
const worthDebating = (q: string) => !SPORTS.test(q) && !CRYPTO.test(q) && !PRICE_LINE.test(q);
const KALSHI_PAGES = 3; // the events list is unsorted, so rank the first 600 by volume
const KALSHI_CACHE_MS = 5 * 60 * 1000;

interface GammaMarket {
  id: string;
  question: string;
  description: string;
  endDate: string;
  outcomePrices: string; // JSON string, e.g. '["0.165", "0.835"]' (YES, NO)
  clobTokenIds: string; // JSON string: [YES token, NO token]
  volumeNum: number;
  volume1wk: number;
  volume1mo: number;
  liquidityNum: number;
  slug?: string;
  oneWeekPriceChange?: number; // assumed to be a fraction, like outcomePrices
  closed?: boolean;
  events?: { id: string }[];
  sportsMarketType?: string; // set on game markets (moneyline, spreads, ...)
}

/** Kalshi sends every number as a string, e.g. "0.0900". */
interface KalshiMarket {
  ticker: string;
  event_ticker: string;
  market_type: string;
  status: string;
  title: string;
  yes_sub_title: string;
  rules_primary: string;
  rules_secondary?: string;
  close_time: string;
  last_price_dollars: string;
  previous_price_dollars: string;
  yes_bid_dollars: string;
  yes_ask_dollars: string;
  volume_fp: string;
  volume_24h_fp: string;
  open_interest_fp: string;
  result: string; // "yes" | "no" once settled, "" before
}

interface KalshiEvent {
  event_ticker: string;
  series_ticker: string;
  title: string;
  category: string;
  markets?: KalshiMarket[];
}

interface BookLevel {
  price: string;
  size: string;
}

const usd = (n: number) =>
  !Number.isFinite(n) ? "n/a" : n >= 1e6 ? `$${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `$${Math.round(n / 1e3)}K` : `$${Math.round(n)}`;
const cents = (p: number) => `${Math.round(p * 100)}¢`;

// ponytail: keyword guess, because Gamma's category field is unreliable. Upgrade: map event tags.
const CATEGORY_RULES: [Category, RegExp][] = [
  ["Politics", /\b(elections?|president|presidential|senate|house|congress|nominee|nomination|primary|trump|vote|governor|party|republican|democratic|speaker|prime minister)\b/i],
  ["Economy", /\b(fed|rates?|inflation|recession|gdp|cpi|tariffs?|oil|bitcoin|stocks?|unemployment)\b/i],
  ["Technology", /\b(ai|openai|apple|google|nvidia|tesla|chips?|spacex)\b/i],
  ["Climate", /\b(climate|temperature|hurricane|earthquake|hottest)\b/i],
  ["Culture", /\b(movie|oscars?|grammys?|album|gta|box office|super bowl)\b/i],
];
const categorise = (q: string): Category => CATEGORY_RULES.find(([, re]) => re.test(q))?.[0] ?? "World";

function toMarket(g: GammaMarket): Market | null {
  let yes: number;
  let tokens: string[];
  try {
    yes = Number(JSON.parse(g.outcomePrices)[0]);
    tokens = JSON.parse(g.clobTokenIds);
  } catch {
    return null;
  }
  if (!Number.isFinite(yes)) return null;

  // Gamma omits oneWeekPriceChange on some markets; show "n/a" rather than a fake 0.
  const hasWeek = typeof g.oneWeekPriceChange === "number" && Number.isFinite(g.oneWeekPriceChange);
  const weekPts = hasWeek ? Math.round(g.oneWeekPriceChange! * 100) : 0;
  const pace = g.volume1mo > 0 ? g.volume1wk / (g.volume1mo / 4.3) : 1; // this week vs a typical week
  const end = new Date(g.endDate);
  return {
    id: `${LIVE_PREFIX}${g.id}`,
    question: g.question,
    description: g.description,
    category: categorise(g.question),
    platform: "Polymarket",
    marketProb: yes,
    change24h: weekPts,
    changeLabel: "Past week",
    volume: usd(g.volumeNum),
    closes: Number.isNaN(end.getTime()) ? undefined : end.toISOString(),
    resolves: Number.isNaN(end.getTime())
      ? "Date TBD"
      : end.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }),
    history: [], // ponytail: no price-history chart for live markets. Upgrade: CLOB /prices-history.
    signals: [
      {
        label: "Past week",
        value: hasWeek ? `${weekPts > 0 ? "+" : ""}${weekPts} pts` : "n/a",
        note: hasWeek ? "Crowd price move over seven days" : "Not reported for this market",
        tone: !hasWeek ? "neutral" : weekPts > 0 ? "up" : weekPts < 0 ? "down" : "neutral",
      },
      {
        label: "Trading pace",
        value: pace > 1.2 ? "Busier" : pace < 0.8 ? "Quieter" : "Steady",
        note: "This week's volume vs its monthly average",
        tone: "neutral",
      },
      { label: "Liquidity", value: usd(g.liquidityNum), note: "Money resting in the order book", tone: "neutral" },
    ],
    summary: "The committee's call is a weighted average of its four specialists' revised numbers.",
    keywords: [],
    live: true,
    tokenId: tokens[0],
    url: g.slug ? `https://polymarket.com/market/${g.slug}` : undefined,
  };
}

async function getJson<T>(url: string, revalidate = 60, cache: "next" | "none" = "next"): Promise<T> {
  const res = await fetch(url, {
    ...(cache === "next" ? { next: { revalidate } } : { cache: "no-store" }),
    signal: AbortSignal.timeout(6000),
  });
  if (!res.ok) throw new Error(`${url} responded ${res.status}`);
  return (await res.json()) as T;
}

/** Gamma markets worth debating, best first. Strike ladders ("Fed cut 25 / 50 / 75 bps") share an event, so one per event. */
function rankGamma(rows: GammaMarket[]): Market[] {
  const best = new Map<string, { m: Market; score: number }>();
  for (const g of rows) {
    if (g.sportsMarketType || !worthDebating(g.question)) continue;
    const m = toMarket(g);
    if (!m || !debatable(m.marketProb)) continue;
    const score = feedScore(m.marketProb, g.volume1wk, m.closes);
    const key = g.events?.[0]?.id ?? g.id;
    if ((best.get(key)?.score ?? -1) < score) best.set(key, { m, score });
  }
  return [...best.values()].sort((a, b) => b.score - a.score).map(({ m }) => m);
}

async function listLiveMarkets(): Promise<Market[]> {
  try {
    const pages = await Promise.all(
      Array.from({ length: LIVE_PAGES }, (_, i) =>
        getJson<GammaMarket[]>(`${GAMMA}/markets?active=true&closed=false&order=volume1wk&ascending=false&limit=100&offset=${i * 100}`).catch(() => []),
      ),
    );
    return rankGamma(pages.flat()).slice(0, POOL);
  } catch (err) {
    console.error("[live] Polymarket list failed:", err);
    return [];
  }
}

// Kalshi's own categories, mapped onto ours. Anything else falls back to the keyword guess.
const KALSHI_CATEGORIES: Record<string, Category> = {
  Politics: "Politics",
  Elections: "Politics",
  Economics: "Economy",
  Financials: "Economy",
  Companies: "Economy",
  "Climate and Weather": "Climate",
  "Science and Technology": "Technology",
  Entertainment: "Culture",
  World: "World",
};

function kalshiToMarket(m: KalshiMarket, e: KalshiEvent): Market | null {
  const num = (s: string) => Number(s);
  const last = num(m.last_price_dollars);
  const bid = num(m.yes_bid_dollars);
  const ask = num(m.yes_ask_dollars);
  // A last trade can be stale, so prefer the midpoint of a tight quote.
  const yes = bid > 0 && ask > 0 && ask - bid <= 0.1 ? (bid + ask) / 2 : last;
  if (!Number.isFinite(yes)) return null;
  const prev = num(m.previous_price_dollars);
  const dayPts = Number.isFinite(prev) && prev > 0 ? Math.round((last - prev) * 100) : 0;
  const single = (e.markets?.length ?? 1) <= 1;
  const end = new Date(m.close_time);
  return {
    id: `${KALSHI_PREFIX}${m.ticker}`,
    // Multi-outcome events become one yes/no question per outcome. Kalshi usually titles each market as a full
    // question ("Will Manchester United be relegated from EPL in 2026-27 Season?"), which says what YES means;
    // otherwise "Event — outcome?".
    question: single || /^will\b.*\?$/i.test(m.title.trim()) ? m.title : `${e.title.replace(/\?\s*$/, "")} — ${m.yes_sub_title}?`,
    description: m.rules_primary,
    extraRules: m.rules_secondary?.trim() || undefined,
    category: KALSHI_CATEGORIES[e.category] ?? categorise(e.title),
    platform: "Kalshi",
    marketProb: yes,
    change24h: dayPts,
    changeLabel: "Since yesterday",
    volume: usd(num(m.volume_fp)), // contracts pay $1, so contracts traded ≈ dollars at stake
    closes: Number.isNaN(end.getTime()) ? undefined : end.toISOString(),
    resolves: Number.isNaN(end.getTime())
      ? "Date TBD"
      : end.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }),
    history: [],
    signals: [
      {
        label: "Since yesterday",
        value: `${dayPts > 0 ? "+" : ""}${dayPts} pts`,
        note: "Last trade vs yesterday's close",
        tone: dayPts > 0 ? "up" : dayPts < 0 ? "down" : "neutral",
      },
      { label: "Spread", value: bid > 0 && ask > 0 ? `${cents(bid)}–${cents(ask)}` : "n/a", note: "Best bid to best ask for YES", tone: "neutral" },
      { label: "Open interest", value: usd(num(m.open_interest_fp)), note: "Contracts still held", tone: "neutral" },
    ],
    summary: "The committee's call is a weighted average of its four specialists' revised numbers.",
    keywords: [],
    live: true,
    ticker: m.ticker,
    series: e.series_ticker,
    url: `https://kalshi.com/markets/${e.series_ticker.toLowerCase()}`,
  };
}

let kalshiCache: { markets: Market[]; expiresAt: number } | undefined;
let kalshiRequest: Promise<Market[]> | undefined;

async function listKalshiMarkets(): Promise<Market[]> {
  if (kalshiCache && kalshiCache.expiresAt > Date.now()) return kalshiCache.markets;
  if (kalshiRequest) return kalshiRequest;

  kalshiRequest = (async () => {
    try {
      const events: KalshiEvent[] = [];
      let cursor = "";
      for (let page = 0; page < KALSHI_PAGES; page++) {
        const d = await getJson<{ events: KalshiEvent[]; cursor?: string }>(
          `${KALSHI}/events?status=open&with_nested_markets=true&limit=200${cursor ? `&cursor=${cursor}` : ""}`,
          300,
          "none",
        );
        events.push(...d.events);
        if (!d.cursor) break;
        cursor = d.cursor;
      }
      // ponytail: sports are skipped because the app has no Sports category and game markets close within hours.
      const picks = events
        .filter((e) => e.category !== "Sports" && e.category !== "Crypto" && worthDebating(e.title))
        .flatMap((e) => {
          const top = (e.markets ?? [])
            .filter((m) => m.market_type === "binary" && m.status === "active")
            .sort((a, b) => Number(b.volume_fp) - Number(a.volume_fp))[0];
          const market = top && kalshiToMarket(top, e);
          return market && debatable(market.marketProb) ? [{ market, score: feedScore(market.marketProb, Number(top.volume_24h_fp), market.closes) }] : [];
        })
        .sort((a, b) => b.score - a.score)
        .slice(0, POOL);
      const markets = picks.map(({ market }) => market);
      kalshiCache = { markets, expiresAt: Date.now() + KALSHI_CACHE_MS };
      return markets;
    } catch (err) {
      console.error("[live] Kalshi list failed:", err);
      return [];
    } finally {
      kalshiRequest = undefined;
    }
  })();

  return kalshiRequest;
}

/**
 * The feed: the top FEED_SIZE live markets across both platforms, then topped up so each category has
 * PER_CATEGORY (where the platforms have that many), in rank order. Empty if both are down.
 */
export async function listMarkets(): Promise<Market[]> {
  const [poly, kalshi] = await Promise.all([listLiveMarkets(), listKalshiMarkets()]);
  // Each list is already ranked; alternate them so neither platform buries the other.
  const ranked = Array.from({ length: Math.max(poly.length, kalshi.length) }, (_, i) => [poly[i], kalshi[i]])
    .flat()
    .filter((m): m is Market => !!m);
  const picked = new Set(ranked.slice(0, FEED_SIZE));
  const count = new Map<string, number>();
  for (const m of picked) count.set(m.category, (count.get(m.category) ?? 0) + 1);
  for (const m of ranked) {
    if (picked.has(m) || (count.get(m.category) ?? 0) >= PER_CATEGORY) continue;
    picked.add(m);
    count.set(m.category, (count.get(m.category) ?? 0) + 1);
  }
  return ranked.filter((m) => picked.has(m));
}

/** Scripted practice markets at /demo: they debate without the API or live data. */
export const listDemoMarkets = (): Market[] => MARKETS;

const KALSHI_TICKER = /^[A-Z0-9][A-Z0-9.\-]{0,99}$/i; // keeps the id from reaching other Kalshi paths

async function loadPolymarket(gammaId: string): Promise<Market | undefined> {
  if (!/^\d+$/.test(gammaId)) return undefined; // keeps the id from reaching other Gamma paths
  const res = await fetch(`${GAMMA}/markets/${gammaId}`, { next: { revalidate: 60 }, signal: AbortSignal.timeout(6000) });
  if (res.status === 404) return undefined;
  if (!res.ok) throw new Error(`Polymarket responded ${res.status} for market ${gammaId}`);
  return toMarket((await res.json()) as GammaMarket) ?? undefined;
}

async function loadKalshi(ticker: string): Promise<Market | undefined> {
  if (!KALSHI_TICKER.test(ticker)) return undefined;
  const res = await fetch(`${KALSHI}/markets/${ticker}`, { next: { revalidate: 60 }, signal: AbortSignal.timeout(6000) });
  if (res.status === 404) return undefined;
  if (!res.ok) throw new Error(`Kalshi responded ${res.status} for market ${ticker}`);
  const { market } = (await res.json()) as { market: KalshiMarket };
  const { event } = await getJson<{ event: KalshiEvent; markets: KalshiMarket[] }>(`${KALSHI}/events/${market.event_ticker}?with_nested_markets=true`, 300);
  return kalshiToMarket(market, event) ?? undefined;
}

/** `pm-<id>` goes to Polymarket, `ks-<ticker>` to Kalshi; any other id is looked up in the demo set. */
export async function loadMarket(id: string): Promise<Market | undefined> {
  if (id.startsWith(LIVE_PREFIX)) return loadPolymarket(id.slice(LIVE_PREFIX.length));
  if (id.startsWith(KALSHI_PREFIX)) return loadKalshi(id.slice(KALSHI_PREFIX.length));
  return getMarket(id);
}

/** A live market plus its daily crowd-price history, for the market page. */
export async function loadMarketWithHistory(id: string): Promise<Market | undefined> {
  const m = await loadMarket(id);
  if (!m?.live) return m;
  const [history, quote] = await Promise.all([priceHistory(m), tradeQuote(m)]);
  return { ...m, history, quote: quote ?? undefined };
}

const dayLabel = (unixSeconds: number) =>
  new Date(unixSeconds * 1000).toLocaleDateString("en-US", { month: "short", day: "2-digit" });

/** Last 30 days of the crowd's YES price, one point per day. Empty on any failure. */
async function priceHistory(m: Market): Promise<Market["history"]> {
  try {
    if (m.tokenId) {
      const d = await getJson<{ history: { t: number; p: number }[] }>(
        `${CLOB}/prices-history?market=${m.tokenId}&interval=1m&fidelity=1440`,
        900,
      );
      return d.history.filter((h) => Number.isFinite(h.p)).map((h) => ({ label: dayLabel(h.t), market: h.p }));
    }
    if (m.ticker && m.series) {
      const end = Math.floor(Date.now() / 1000 / 3600) * 3600; // rounded so the cached URL is reused for an hour
      const d = await getJson<{
        candlesticks: { end_period_ts: number; price: { close_dollars?: string }; yes_bid: { close_dollars?: string }; yes_ask: { close_dollars?: string } }[];
      }>(`${KALSHI}/series/${m.series}/markets/${m.ticker}/candlesticks?start_ts=${end - 30 * 86400}&end_ts=${end}&period_interval=1440`, 900);
      return d.candlesticks.flatMap((c) => {
        // Days without a trade have no price; fall back to the quote midpoint.
        const bid = Number(c.yes_bid.close_dollars);
        const ask = Number(c.yes_ask.close_dollars);
        const p = c.price.close_dollars ? Number(c.price.close_dollars) : bid > 0 && ask > 0 ? (bid + ask) / 2 : NaN;
        return Number.isFinite(p) ? [{ label: dayLabel(c.end_period_ts), market: p }] : [];
      });
    }
  } catch (err) {
    console.error("[live] price history failed:", err);
  }
  return [];
}

// The calibration report asks about every logged market on each load, so outcomes are kept in-process: a
// settled outcome never changes and is kept for good; "still open" is re-checked after half an hour; a failed
// check isn't remembered, so the next load simply tries again.
const outcomes = new Map<string, { o: 0 | 1 | null; at: number }>();
const OPEN_RECHECK_MS = 30 * 60 * 1000;

/** 1 if the market resolved YES, 0 if NO, null while it is still open (or on a fetch failure). */
export async function resolution(id: string): Promise<0 | 1 | null> {
  const hit = outcomes.get(id);
  if (hit && (hit.o !== null || Date.now() - hit.at < OPEN_RECHECK_MS)) return hit.o;
  try {
    const o = await checkResolution(id);
    outcomes.set(id, { o, at: Date.now() });
    return o;
  } catch (err) {
    console.error("[live] resolution check failed:", err);
    return hit?.o ?? null;
  }
}

async function checkResolution(id: string): Promise<0 | 1 | null> {
  if (id.startsWith(LIVE_PREFIX)) {
    const gammaId = id.slice(LIVE_PREFIX.length);
    if (!/^\d+$/.test(gammaId)) return null;
    const g = await getJson<GammaMarket>(`${GAMMA}/markets/${gammaId}`, 3600);
    if (!g.closed) return null;
    const yes = Number(JSON.parse(g.outcomePrices)[0]);
    // A resolved market pays out at exactly 1 or 0; anything else is still settling.
    return yes === 1 ? 1 : yes === 0 ? 0 : null;
  }
  if (id.startsWith(KALSHI_PREFIX)) {
    const ticker = id.slice(KALSHI_PREFIX.length);
    if (!KALSHI_TICKER.test(ticker)) return null;
    const { market } = await getJson<{ market: KalshiMarket }>(`${KALSHI}/markets/${ticker}`, 3600);
    return market.result === "yes" ? 1 : market.result === "no" ? 0 : null;
  }
  return null;
}

interface Book {
  bid: number;
  ask: number;
  bidDepth: number; // shares within 5¢ of the midpoint
  askDepth: number;
}

type Level = { p: number; s: number };

/** Best bid/ask and depth near the midpoint, from YES-side bids and asks in any order. */
function summariseBook(bids: Level[], asks: Level[]): Book | null {
  const ok = (l: Level) => Number.isFinite(l.p) && Number.isFinite(l.s);
  bids = bids.filter(ok);
  asks = asks.filter(ok);
  if (!bids.length || !asks.length) return null;
  const bid = Math.max(...bids.map((l) => l.p));
  const ask = Math.min(...asks.map((l) => l.p));
  const mid = (bid + ask) / 2;
  const depth = (levels: Level[]) => levels.filter((l) => Math.abs(l.p - mid) <= 0.05).reduce((sum, l) => sum + l.s, 0);
  return { bid, ask, bidDepth: depth(bids), askDepth: depth(asks) };
}

/** The YES-side book as bids and asks, from either platform. Kalshi lists bids only: a NO bid at q is a YES ask at 1 − q. */
async function bookLevels(m: Market): Promise<{ bids: Level[]; asks: Level[] } | null> {
  if (m.tokenId) {
    const b = await getJson<{ bids: BookLevel[]; asks: BookLevel[] }>(`${CLOB}/book?token_id=${m.tokenId}`, 30);
    const levels = (ls: BookLevel[]) => ls.map((l) => ({ p: Number(l.price), s: Number(l.size) }));
    return { bids: levels(b.bids), asks: levels(b.asks) };
  }
  if (m.ticker) {
    const { orderbook_fp: b } = await getJson<{ orderbook_fp: { yes_dollars?: [string, string][]; no_dollars?: [string, string][] } }>(
      `${KALSHI}/markets/${m.ticker}/orderbook`,
      30,
    );
    return {
      bids: (b.yes_dollars ?? []).map(([p, s]) => ({ p: Number(p), s: Number(s) })),
      asks: (b.no_dollars ?? []).map(([p, s]) => ({ p: Math.round((1 - Number(p)) * 10000) / 10000, s: Number(s) })),
    };
  }
  return null;
}

async function orderBook(m: Market): Promise<Book | null> {
  try {
    const b = await bookLevels(m);
    return b && summariseBook(b.bids, b.asks);
  } catch (err) {
    console.error("[live] order book failed:", err);
  }
  return null;
}

/**
 * What a buyer pays for each side now. YES is bought from the YES asks; NO from the YES bids, since buying
 * NO at 1 − q is taking the other side of a YES bid at q. Null when there is no two-sided book.
 */
export async function tradeQuote(m: Market): Promise<Quote | null> {
  try {
    const b = await bookLevels(m);
    if (!b) return null;
    const ok = (l: Level) => Number.isFinite(l.p) && Number.isFinite(l.s) && l.p > 0 && l.p < 1 && l.s > 0;
    const yes = b.asks.filter(ok).map((l) => ({ price: l.p, size: l.s })).sort((x, y) => x.price - y.price);
    const no = b.bids.filter(ok).map((l) => ({ price: Math.round((1 - l.p) * 10000) / 10000, size: l.s })).sort((x, y) => x.price - y.price);
    const sum = summariseBook(b.bids.filter(ok), b.asks.filter(ok));
    if (!yes.length || !no.length || !sum) return null;
    const mid = (sum.bid + sum.ask) / 2;
    const near = (l: Level) => Math.abs(l.p - mid) <= 0.05;
    const depthNearPrice = [...b.bids, ...b.asks].filter(ok).filter(near).reduce((s, l) => s + l.s * l.p, 0);
    return { yes, no, spread: sum.ask - sum.bid, depthNearPrice, fees: m.ticker ? "kalshi" : "none" };
  } catch (err) {
    console.error("[live] quote failed:", err);
    return null;
  }
}

const tag = (xml: string, name: string) =>
  xml.match(new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`))?.[1]?.replace(/^<!\[CDATA\[|\]\]>$/g, "") ?? "";
const decode = (s: string) =>
  s.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'");

async function headlines(question: string): Promise<{ title: string; source: string; date: number }[]> {
  try {
    const url = `https://news.google.com/rss/search?q=${encodeURIComponent(question)}&hl=en-US&gl=US&ceid=US:en`;
    const res = await fetch(url, { next: { revalidate: 900 }, signal: AbortSignal.timeout(6000) });
    if (!res.ok) throw new Error(`Google News responded ${res.status}`);
    const xml = await res.text();
    const items = [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].slice(0, 20).map(([, body]) => {
      const source = decode(tag(body, "source"));
      let title = decode(tag(body, "title"));
      // Google appends " - Source" to every title; the source is already shown separately.
      if (source && title.endsWith(` - ${source}`)) title = title.slice(0, -(source.length + 3));
      return { title, source, date: new Date(tag(body, "pubDate")).getTime() };
    });
    // Newest first, so the agents see what changed lately rather than the most "relevant" old story.
    return items.sort((a, b) => (b.date || 0) - (a.date || 0)).slice(0, 8);
  } catch (err) {
    console.error("[live] headlines failed:", err);
    return [];
  }
}

const shortDate = (ms: number) =>
  Number.isFinite(ms) ? new Date(ms).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : "undated";

/** The 30-day crowd price as a few readable numbers, since the agents can't see the chart. */
function describeHistory(h: Market["history"]): string | null {
  if (h.length < 2) return null;
  const ps = h.map((p) => p.market);
  const at = (i: number) => `${cents(h[i].market)} (${h[i].label})`;
  const weekAgo = h.length >= 9 ? ` → ${at(h.length - 8)} a week before the last close` : "";
  // The last daily close can lag the live quote, which the agents get separately as the crowd price.
  return `Daily closing YES price over the last ${h.length} days: ${at(0)}${weekAgo} → ${at(h.length - 1)} at the last close. Range ${cents(Math.min(...ps))}–${cents(Math.max(...ps))}.`;
}

const pts = (x: number) => `${Math.round(x * 100)} pts`;
const HAZARD_QUESTION = /\b(by|before)\b/i; // "Will X happen by/before <date>?": a waiting-time question

/**
 * Builds each specialist's own briefing from live data, so they argue from different evidence rather than
 * re-reading the same page (correlated errors don't cancel when averaged). The maths is in lib/forecast.ts.
 */
/**
 * The tabular model's probability from the forecast API (ml/serve), trained on resolved markets. Null when
 * ML_URL isn't set or the API fails: it's one more input for Gilbert, never something a debate waits on.
 */
async function modelForecast(id: string, crowd: number): Promise<{ probability: number; model: string } | null> {
  const base = process.env.ML_URL;
  // Without an API, the served model (the recalibrated crowd: two coefficients from ml/train/train.py) runs inline.
  if (!base) return { probability: sigmoid(recalibration.a * logit(crowd) + recalibration.b), model: "recalibrated crowd" };
  try {
    const res = await fetch(`${base.replace(/\/$/, "")}/predict`, {
      method: "POST",
      headers: { "content-type": "application/json", ...(process.env.ML_TOKEN ? { "x-ml-token": process.env.ML_TOKEN } : {}) },
      body: JSON.stringify({ market_id: id }),
      signal: AbortSignal.timeout(8000),
      cache: "no-store",
    });
    if (!res.ok) return null;
    const d = (await res.json()) as { probability?: number; model?: string };
    // The reply lands in an LLM prompt, so accept only a probability and a short plain model name.
    if (typeof d.probability !== "number" || !(d.probability >= 0 && d.probability <= 1)) return null;
    const name = typeof d.model === "string" && /^[a-z0-9 _-]{1,40}$/i.test(d.model) ? d.model.replace(/_/g, " ") : "model";
    return { probability: d.probability, model: name };
  } catch (err) {
    console.error("[live] model forecast failed:", err);
    return null;
  }
}

export async function withLiveContext(m: Market): Promise<Market> {
  if (!m.live) return m;
  const [book, news, history, model] = await Promise.all([orderBook(m), headlines(m.question), priceHistory(m), modelForecast(m.id, m.marketProb)]);
  const now = Date.now();
  const days = m.closes ? (new Date(m.closes).getTime() - now) / 864e5 : NaN;
  const daysText = Number.isFinite(days) && days > 0 ? `${Math.round(days)} days until the market closes (${m.resolves}).` : `Resolves ${m.resolves}.`;

  // ---------- Gilbert: the numbers ----------
  const quant: string[] = [daysText];
  const trend = describeHistory(history);
  if (trend) quant.push(trend);
  const vol = logitVolatility(history.map((h) => h.market));
  if (vol !== null) {
    // In probability terms a log-odds move of σ near price p is about p(1 − p)σ.
    const typical = m.marketProb * (1 - m.marketProb) * vol;
    quant.push(`Volatility: day-to-day moves in log-odds have a standard deviation of ${vol.toFixed(2)}, about ${pts(typical)} a day at today's price.`);
  }
  if (book) {
    const imb = bookImbalance(book.bidDepth, book.askDepth);
    quant.push(
      `Order book: best bid ${cents(book.bid)}, best ask ${cents(book.ask)}. Order-flow imbalance within 5¢ of the price is ${imb >= 0 ? "+" : ""}${imb.toFixed(2)} (+1 all buyers, −1 all sellers).`,
    );
  }
  if (HAZARD_QUESTION.test(m.question) && Number.isFinite(days) && days > 0) {
    const h = impliedHazard(m.marketProb, days);
    if (h) quant.push(`Implied hazard: if the event has a constant chance each day, the price implies ${(h.perDay * 100).toFixed(2)}% per day, or ${Math.round(h.nextWeek * 100)}% over the next 7 days. Compare that with how often this kind of event actually happens.`);
  }
  quant.push(`Signals: ${m.signals.map((s) => `${s.label}: ${s.value} (${s.note})`).join("; ")}.`);
  if (model) {
    quant.push(
      `Statistical model (${model.model}, trained on resolved Polymarket/Kalshi markets from price, momentum, volatility and age): ${cents(model.probability)} YES. It mostly corrects the crowd's systematic tilts; treat it as a prior, not news.`,
    );
  }

  // ---------- Ida: the news, weighted by recency ----------
  const dated = news.filter((n) => Number.isFinite(n.date));
  const ageH = (n: { date: number }) => (now - n.date) / 36e5;
  const recent = dated.filter((n) => ageH(n) <= 72).length;
  const before = dated.filter((n) => ageH(n) > 72 && ageH(n) <= 168).length;
  const newsLines = news.length
    ? [
        `News velocity: ${recent} of these headlines are from the last 72 hours and ${before} from the 4 days before that.`,
        `Headlines, newest first, each with its recency weight (halves every 3 days):`,
        ...news.map((n) => `- ${shortDate(n.date)} · weight ${Number.isFinite(n.date) ? recencyWeight(ageH(n)).toFixed(2) : "?"} · ${n.title} (${n.source})`),
      ]
    : ["No recent headlines could be found for this market."];

  // ---------- Barbara: the rules and the outside view, blind to the crowd's price (lib/llm.ts PRICE_BLIND) ----------
  const rules = [
    daysText,
    `Full resolution rules: ${m.description}`,
    ...(m.extraRules ? [`Further rules: ${m.extraRules}`] : []),
  ];
  // Structural changes (deductions, ownership, rules) are often only in the news.
  if (news.length) {
    rules.push(
      "Recent headlines. Look only for structural changes (points deductions, ownership or funding, rule changes, official decisions); results and form are Ida's job:",
      ...news.slice(0, 6).map((n) => `- ${shortDate(n.date)} · ${n.title}`),
    );
  }

  return {
    ...m,
    briefs: {
      quinn: quant.join("\n"),
      mara: newsLines.join("\n"),
      atlas: rules.join("\n"),
      rhea: [daysText, ...(trend ? [trend] : [])].join("\n"),
    },
  };
}

/** One search result: enough for a result card; the market page loads the rest. */
export interface SearchHit {
  id: string;
  question: string;
  platform: Market["platform"];
  category: Category;
  prob: number;
  resolves: string;
  volume: string;
}

const dateLabel = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "Date TBD" : d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
};
const PER_EVENT = 5; // most matching outcomes kept from one event (a 20-team league is one event)

// Words that carry no meaning in a market question. Polymarket's search does worse with them in
// ("manchester united to be relegated" finds Champions League markets), so they're dropped first.
const STOP = new Set("a an and are be been by can could do does for from has have how if in into is it its of on or the this to was what when where which who will with would".split(" "));
const words = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[^a-z0-9 ]+/g, " ").split(/\s+/).filter(Boolean);
/** First five letters, so "relegated", "relegation" and "relegate" all match. */
const stem = (w: string) => (w.length > 5 ? w.slice(0, 5) : w);
export const searchTerms = (q: string) => [...new Set(words(q).filter((w) => !STOP.has(w)))].slice(0, 8);

/** Share of the query's terms found in `text` (0 to 1). Short terms must match a whole word; longer ones by stem. */
export function relevance(terms: string[], text: string): number {
  if (!terms.length) return 0;
  const tokens = words(text);
  const hit = (t: string) => tokens.some((w) => (t.length <= 3 ? w === t : w.startsWith(stem(t))));
  return terms.filter(hit).length / terms.length;
}

type Candidate = { hit: SearchHit; text: string; volume: number; event: string };

async function searchPolymarket(query: string): Promise<Candidate[]> {
  const d = await getJson<{ events?: { id?: string; title?: string; markets?: GammaMarket[] }[] }>(
    `${GAMMA}/public-search?q=${encodeURIComponent(query)}&limit_per_type=20&events_status=active`,
    120,
  );
  return (d.events ?? []).flatMap((e, i) =>
    (e.markets ?? [])
      // Single-game lines (moneyline, spreads) settle within hours: nothing to debate. Season markets are fine.
      .filter((g) => !g.closed && !g.sportsMarketType)
      .flatMap((g) => {
        const m = toMarket(g);
        if (!m) return [];
        const hit = { id: m.id, question: m.question, platform: m.platform, category: m.category, prob: m.marketProb, resolves: m.resolves, volume: m.volume };
        return [{ hit, text: `${g.question} ${e.title ?? ""}`, volume: g.volumeNum || 0, event: `pm-${e.id ?? i}` }];
      }),
  );
}

interface KalshiSearchSeries {
  event_ticker: string;
  event_title: string;
  category: string;
  markets?: { ticker: string; title: string; yes_subtitle: string; yes_bid_dollars: string; yes_ask_dollars: string; last_price_dollars: string; close_ts: string; volume: number; result: string }[];
}

/**
 * ponytail: Kalshi's public API has no text search, so this uses the endpoint kalshi.com's own search box calls.
 * Undocumented and may change; it fails soft (Polymarket results still show). Upgrade: an index of open events.
 */
async function searchKalshi(query: string): Promise<Candidate[]> {
  const d = await getJson<{ current_page?: KalshiSearchSeries[] }>(
    `https://api.elections.kalshi.com/v1/search/series?query=${encodeURIComponent(query)}&page_size=20`,
    120,
  );
  const now = Date.now();
  return (d.current_page ?? []).flatMap((s) =>
    (s.markets ?? [])
      // Under two days out is a single game or already decided.
      .filter((m) => !m.result && new Date(m.close_ts).getTime() > now + 2 * 864e5 && KALSHI_TICKER.test(m.ticker))
      .map((m) => {
        const bid = Number(m.yes_bid_dollars);
        const ask = Number(m.yes_ask_dollars);
        const prob = bid > 0 && ask > 0 && ask - bid <= 0.1 ? (bid + ask) / 2 : Number(m.last_price_dollars);
        const hit: SearchHit = {
          id: `${KALSHI_PREFIX}${m.ticker}`,
          // Kalshi's market titles are full questions ("Will Ipswich Town be relegated from EPL in 2026-27 Season?").
          question: m.title || `${s.event_title.replace(/\?\s*$/, "")} — ${m.yes_subtitle}?`,
          platform: "Kalshi",
          category: KALSHI_CATEGORIES[s.category] ?? categorise(s.event_title),
          prob: Number.isFinite(prob) ? prob : 0.5,
          resolves: dateLabel(m.close_ts),
          volume: usd(m.volume),
        };
        return { hit, text: `${m.title} ${m.yes_subtitle} ${s.event_title}`, volume: m.volume || 0, event: `ks-${s.event_ticker}` };
      }),
  );
}

/**
 * Live markets on either platform matching `q`. The platforms match loosely (a search for one team returns
 * every event that team is in), so each market is scored on how many of the query's words it contains:
 * only the best-matching ones are kept, then the busiest first, at most PER_EVENT per event.
 */
export async function searchMarkets(q: string): Promise<SearchHit[]> {
  const terms = searchTerms(q);
  if (!terms.length || terms.join("").length < 2) return [];
  const query = terms.join(" ");
  const soft = (p: Promise<Candidate[]>, name: string) =>
    p.catch((err) => {
      console.error(`[search] ${name} failed:`, err);
      return [] as Candidate[];
    });
  const all = (await Promise.all([soft(searchPolymarket(query), "Polymarket"), soft(searchKalshi(query), "Kalshi")])).flat();
  const scored = all.map((c) => ({ ...c, score: relevance(terms, c.text) })).filter((c) => c.score >= 0.5);
  if (!scored.length) return [];
  // Keep the top tier: everything matching all the words if anything does, otherwise the best partial matches.
  const top = Math.max(...scored.map((c) => c.score));
  const perEvent = new Map<string, number>();
  const seen = new Set<string>();
  return scored
    .filter((c) => c.score >= top - 1e-9)
    .sort((a, b) => b.volume - a.volume)
    .filter((c) => {
      const n = perEvent.get(c.event) ?? 0;
      if (n >= PER_EVENT || seen.has(c.hit.id)) return false;
      perEvent.set(c.event, n + 1);
      seen.add(c.hit.id);
      return true;
    })
    .map((c) => c.hit)
    .slice(0, 30);
}
