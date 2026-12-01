// Forward test: debate live markets that resolve before the end of this year, so /calibration can score
// the committee against the crowd once they resolve. Markets resolving after the model's training cutoff
// can't leak their outcome into the forecast.
//
//   npm run forward-test                 list candidate markets (free)
//   npm run forward-test -- --run        debate them and log each call (~$0.004 per market on Haiku)
//   npm run forward-test -- --run --limit 10
//   npm run forward-test -- --by 2026-11-20      only markets closing by the end of that day (UTC)
import { registerHooks } from "node:module";
import { createRequire } from "node:module";
import { mock } from "node:test";

const root = new URL("../", import.meta.url);
registerHooks({
  resolve(spec, ctx, next) {
    if (spec.startsWith("@/")) spec = new URL(spec.slice(2), root).href;
    try {
      return next(spec, ctx);
    } catch (err) {
      if (spec.startsWith(".") || spec.startsWith("file:")) return next(`${spec}.ts`, ctx);
      throw err;
    }
  },
});
const require = createRequire(import.meta.url);
require("@next/env").loadEnvConfig(new URL(".", root).pathname.replace(/^\/([A-Za-z]:)/, "$1"), true, { info() {}, error() {} });
process.env.MOCK_STREAM_DELAY_MS = "0";

const args = process.argv.slice(2);
const run = args.includes("--run");
const limit = Number(args[args.indexOf("--limit") + 1]) || 20;

const now = new Date();
const by = args.includes("--by") ? args[args.indexOf("--by") + 1] : null;
if (by && !/^\d{4}-\d{2}-\d{2}$/.test(by)) throw new Error("--by takes a date like 2026-11-20");
const yearEnd = by ? new Date(`${by}T23:59:59Z`) : new Date(Date.UTC(now.getUTCFullYear(), 11, 31, 23, 59, 59));
// ponytail: keyword filter for sports and near-certain prices. Near-0/1 markets score well for everyone
// and hide differences between methods. Upgrade: use each platform's category tags.
const SPORTS = /\b(vs\.?|o\/u|spread|nfl|nba|mlb|nhl|ncaa|premier league|uefa|ufc|grand prix|exact score|win on \d{4}-\d{2}-\d{2}|college football|regular season|major|esports?|counter-strike|league of legends)\b/i;
// Crypto price paths are close to a coin flip the agents can't read, so they add noise, not signal.
const CRYPTO = /\b(bitcoin|btc|ethereum|eth|solana|sol|xrp|dogecoin)\b/i;
// Markets closing within two days are usually decided already, and the agents can read the answer in the news.
const MIN_DAYS = 2;
const soonest = new Date(now.getTime() + MIN_DAYS * 86400000);
const usable = (q, p) => !SPORTS.test(q) && !CRYPTO.test(q) && p >= 0.05 && p <= 0.95;

/**
 * One market per event: strike ladders ("BTC above $60k / $61k / ...") settle together on one price,
 * so ten of them are one data point, not ten. Keeps the market priced closest to 50%.
 */
function onePerEvent(rows, event, price) {
  const best = new Map();
  for (const r of rows) {
    const cur = best.get(event(r));
    if (!cur || Math.abs(price(r) - 0.5) < Math.abs(price(cur) - 0.5)) best.set(event(r), r);
  }
  return [...best.values()];
}

async function json(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`${url} responded ${res.status}`);
  return res.json();
}

async function polymarketIds() {
  const url = `https://gamma-api.polymarket.com/markets?active=true&closed=false&end_date_min=${soonest.toISOString()}&end_date_max=${yearEnd.toISOString()}&order=volumeNum&ascending=false&limit=100`;
  const price = (g) => Number(JSON.parse(g.outcomePrices ?? "[]")[0]);
  const rows = (await json(url)).filter((g) => usable(g.question, price(g)));
  return onePerEvent(rows, (g) => g.events?.[0]?.id ?? g.id, price).map((g) => `pm-${g.id}`);
}

async function kalshiIds() {
  const ts = (d) => Math.floor(d.getTime() / 1000);
  const url = `https://api.elections.kalshi.com/trade-api/v2/markets?status=open&min_close_ts=${ts(soonest)}&max_close_ts=${ts(yearEnd)}&mve_filter=exclude&limit=1000`; // without the filter, parlays fill the page
  const { markets } = await json(url);
  const price = (m) => Number(m.last_price_dollars);
  const rows = markets
    .filter((m) => m.market_type === "binary" && !m.ticker.startsWith("KXMVE")) // KXMVE = sports parlays
    .filter((m) => usable(m.title, price(m)));
  return onePerEvent(rows, (m) => m.event_ticker, price)
    .sort((a, b) => Number(b.volume_fp) - Number(a.volume_fp))
    .map((m) => `ks-${m.ticker}`);
}

const { loadMarket } = await import(new URL("lib/providers.ts", root).href);
// Calibration scores only each market's first call, so a market already logged would be paid for and ignored.
const logged = process.env.DATABASE_URL
  ? new Set((await require("@neondatabase/serverless").neon(process.env.DATABASE_URL)`SELECT DISTINCT market_id FROM calibration_calls`).map((r) => r.market_id))
  : new Set();
const fresh = (ids) => ids.filter((id) => !logged.has(id));
const [poly, kalshi] = await Promise.all([
  polymarketIds().then(fresh).catch((e) => (console.error(e.message), [])),
  kalshiIds().then(fresh).catch((e) => (console.error(e.message), [])),
]);
if (logged.size) console.log(`Skipping ${logged.size} markets already logged (only a market's first call is scored).`);
// Alternate platforms so a small --limit still covers both.
const ids = [];
for (let i = 0; ids.length < limit && (i < poly.length || i < kalshi.length); i++) {
  if (poly[i]) ids.push(poly[i]);
  if (kalshi[i] && ids.length < limit) ids.push(kalshi[i]);
}
const markets = (await Promise.all(ids.map((id) => loadMarket(id).catch(() => undefined)))).filter(Boolean);

console.log(`${markets.length} markets resolving by ${yearEnd.toISOString().slice(0, 10)} (${poly.length} Polymarket, ${kalshi.length} Kalshi candidates)`);
for (const m of markets) console.log(`  ${m.resolves.padEnd(13)} ${String(Math.round(m.marketProb * 100)).padStart(3)}%  ${m.platform.padEnd(10)} ${m.question.slice(0, 80)}`);
if (!run) {
  console.log("\nDry run. Add --run to debate these and log each call.");
  process.exit(0);
}

process.env.LLM_PROVIDER = "anthropic";
if (!process.env.ANTHROPIC_API_KEY) throw new Error("ANTHROPIC_API_KEY is not set");
if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set, so calls could not be logged");
const { neon } = require("@neondatabase/serverless");
const [{ t }] = await neon(process.env.DATABASE_URL)`SELECT to_regclass('public.calibration_calls') AS t`;
if (!t) throw new Error("Table calibration_calls is missing: run scripts/db/schema.sql first, or the debates would be paid for and lost");

// The route reads the login session and the public rate limit; neither applies to this script.
mock.module(new URL("lib/auth.ts", root).href, { namedExports: { currentUser: async () => null, getFollows: async () => [], visitorId: async () => "script" } });
// Forward-test calls are the official record that /calibration scores.
process.env.OFFICIAL_RUNS = "1";
mock.module(new URL("lib/ratelimit.ts", root).href, { namedExports: { claimDebate: async () => null, clientIp: () => "script" } });
const { POST } = await import(new URL("app/api/debate/[id]/route.ts", root).href);
let ok = 0;
for (const m of markets) {
  // Pro off: the ablation is about the four core agents, and Scout's Reddit input varies by viewer.
  const res = await POST(new Request("http://local/api/debate", { method: "POST", body: JSON.stringify({ pro: false, follows: [] }) }), { params: Promise.resolve({ id: m.id }) });
  const events = (await res.text()).split("\n\n").filter(Boolean).map((l) => JSON.parse(l.slice(6)));
  const err = events.find((e) => e.type === "error");
  const consensus = events.find((e) => e.type === "consensus")?.result;
  if (err || !consensus) console.log(`  FAIL ${m.question.slice(0, 60)}: ${err?.message ?? "no consensus"}`);
  else {
    ok++;
    console.log(`  ok   committee ${Math.round(consensus.prob * 100)}% vs crowd ${Math.round(m.marketProb * 100)}%  ${m.question.slice(0, 60)}`);
  }
}
console.log(`\n${ok}/${markets.length} debates logged. Scores appear on /calibration as the markets resolve.`);
