// Forward test: debate live markets that resolve before the end of this year, so /calibration can score
// the committee against the crowd once they resolve. Markets resolving after the model's training cutoff
// can't leak their outcome into the forecast.
//
//   npm run forward-test                 list candidate markets (free)
//   npm run forward-test -- --run        debate them and log each call (~$0.004 per market on Haiku)
//   npm run forward-test -- --run --limit 10
import { registerHooks } from "node:module";
import { createRequire } from "node:module";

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
const yearEnd = new Date(Date.UTC(now.getUTCFullYear(), 11, 31, 23, 59, 59));
// ponytail: keyword filter for sports and near-certain prices. Near-0/1 markets score well for everyone
// and hide differences between methods. Upgrade: use each platform's category tags.
const SPORTS = /\b(vs\.?|o\/u|spread|nfl|nba|mlb|nhl|ncaa|premier league|uefa|ufc|grand prix)\b/i;
const usable = (q, p) => !SPORTS.test(q) && p >= 0.05 && p <= 0.95;

async function json(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`${url} responded ${res.status}`);
  return res.json();
}

async function polymarketIds() {
  const url = `https://gamma-api.polymarket.com/markets?active=true&closed=false&end_date_min=${now.toISOString()}&end_date_max=${yearEnd.toISOString()}&order=volumeNum&ascending=false&limit=100`;
  const rows = await json(url);
  return rows
    .filter((g) => usable(g.question, Number(JSON.parse(g.outcomePrices ?? "[]")[0])))
    .map((g) => `pm-${g.id}`);
}

async function kalshiIds() {
  const ts = (d) => Math.floor(d.getTime() / 1000);
  const url = `https://api.elections.kalshi.com/trade-api/v2/markets?status=open&min_close_ts=${ts(now)}&max_close_ts=${ts(yearEnd)}&limit=1000`;
  const { markets } = await json(url);
  return markets
    .filter((m) => m.market_type === "binary" && !m.ticker.startsWith("KXMVE")) // KXMVE = sports parlays
    .filter((m) => usable(m.title, Number(m.last_price_dollars)))
    .sort((a, b) => Number(b.volume_fp) - Number(a.volume_fp))
    .map((m) => `ks-${m.ticker}`);
}

const { loadMarket } = await import(new URL("lib/providers.ts", root).href);
const [poly, kalshi] = await Promise.all([polymarketIds().catch((e) => (console.error(e.message), [])), kalshiIds().catch((e) => (console.error(e.message), []))]);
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
