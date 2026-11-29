import { bookImbalance, impliedHazard, logitVolatility, recencyWeight } from "./forecast";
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
const LIVE_LIMIT = 12;
const LIVE_CANDIDATES = 100; // fetched by volume, then re-ranked down to LIVE_LIMIT
const KALSHI_LIMIT = 6;

// Feed ranking. Near-certain markets ("Will Jesus return before 2027?" at 1%) have nothing to debate,
// so they're dropped; the rest are ranked by recent trading (damped, so one huge market can't swamp
// the feed) times how open the question still is.
const LONG_SHOT = 0.07;
const debatable = (p: number) => p >= LONG_SHOT && p <= 1 - LONG_SHOT;
/** 1 at a coin flip, 0 at certainty. */
const contested = (p: number) => 1 - Math.abs(p - 0.5) * 2;
const feedScore = (p: number, recentVolume: number) => Math.log10(1 + Math.max(0, recentVolume || 0)) * (0.1 + contested(p));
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

async function listLiveMarkets(): Promise<Market[]> {
  try {
    const rows = await getJson<GammaMarket[]>(
      `${GAMMA}/markets?active=true&closed=false&order=volumeNum&ascending=false&limit=${LIVE_CANDIDATES}`,
    );
    return rows
      .flatMap((g) => {
        const m = toMarket(g);
        return m && debatable(m.marketProb) ? [{ m, score: feedScore(m.marketProb, g.volume1wk) }] : [];
      })
      .sort((a, b) => b.score - a.score)
      .slice(0, LIVE_LIMIT)
      .map(({ m }) => m);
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
    // Multi-outcome events ("Who will be the next Speaker?") become one yes/no question per outcome.
    question: single ? m.title : `${e.title.replace(/\?\s*$/, "")} — ${m.yes_sub_title}?`,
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
        .filter((e) => e.category !== "Sports")
        .flatMap((e) => {
          const top = (e.markets ?? [])
            .filter((m) => m.market_type === "binary" && m.status === "active")
            .sort((a, b) => Number(b.volume_fp) - Number(a.volume_fp))[0];
          const market = top && kalshiToMarket(top, e);
          return market && debatable(market.marketProb) ? [{ market, score: feedScore(market.marketProb, Number(top.volume_24h_fp)) }] : [];
        })
        .sort((a, b) => b.score - a.score)
        .slice(0, KALSHI_LIMIT);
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

/** The feed: live Polymarket and Kalshi markets only, interleaved by rank. Empty if both are down. */
export async function listMarkets(): Promise<Market[]> {
  const [poly, kalshi] = await Promise.all([listLiveMarkets(), listKalshiMarkets()]);
  // Each list is already ranked; alternate them so neither platform buries the other.
  return Array.from({ length: Math.max(poly.length, kalshi.length) }, (_, i) => [poly[i], kalshi[i]])
    .flat()
    .filter((m): m is Market => !!m);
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
export async function withLiveContext(m: Market): Promise<Market> {
  if (!m.live) return m;
  const [book, news, history] = await Promise.all([orderBook(m), headlines(m.question), priceHistory(m)]);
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

  // ---------- Barbara: the rules and the outside view ----------
  const rules = [
    daysText,
    `Full resolution rules: ${m.description}`,
    ...(m.extraRules ? [`Further rules: ${m.extraRules}`] : []),
  ];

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
