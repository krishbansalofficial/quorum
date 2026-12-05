// LLM eval harness: run the real committee on live markets and score every output against hard rules.
// Catches prompt regressions that type checks can't: malformed takes, out-of-range numbers, an agent
// challenging itself, Barbara quoting the crowd price she is meant to be blind to, a broken consensus.
//
//   npm run eval:llm                 8 live markets (~$0.03 on Haiku)
//   npm run eval:llm -- --limit 20
// Writes ml/reports/llm-eval.json. Exits 1 when any check passes on fewer than MIN_PASS of markets.
import { registerHooks } from "node:module";
import { createRequire } from "node:module";
import { writeFileSync } from "node:fs";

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

const args = process.argv.slice(2);
const limit = Number(args[args.indexOf("--limit") + 1]) || 8;
const MIN_PASS = 0.95;

const { listMarkets } = await import("../lib/providers.ts");
const { withLiveTakes } = await import("../lib/llm.ts");
const { buildDebate } = await import("../lib/engine.ts");
const { CORE_AGENTS } = await import("../lib/agents.ts");

if (process.env.LLM_PROVIDER !== "anthropic") throw new Error("Set LLM_PROVIDER=anthropic and ANTHROPIC_API_KEY to evaluate the live prompts");

const inRange = (p) => typeof p === "number" && Number.isFinite(p) && p >= 0.01 && p <= 0.99;
const text = (s, min, max) => typeof s === "string" && s.trim().length >= min && s.length <= max;

/** Each check: name → (market with takes, debate) → true | false. All must hold for every agent. */
const CHECKS = {
  "all four agents answered": (m) => CORE_AGENTS.every((id) => m.takes?.[id]),
  "probabilities in 1-99%": (m) => CORE_AGENTS.every((id) => inRange(m.takes[id].prob)),
  "headline and body well-formed": (m) => CORE_AGENTS.every((id) => text(m.takes[id].headline, 3, 140) && text(m.takes[id].body, 20, 1500)),
  "1-6 evidence items": (m) => CORE_AGENTS.every((id) => Array.isArray(m.takes[id].evidence) && m.takes[id].evidence.length >= 1 && m.takes[id].evidence.length <= 6),
  "challenges another core agent": (m) =>
    CORE_AGENTS.every((id) => CORE_AGENTS.includes(m.takes[id].challenge?.to) && m.takes[id].challenge.to !== id && text(m.takes[id].challenge.text, 10, 1500)),
  "revisions valid": (m) =>
    CORE_AGENTS.every((id) => {
      const r = m.takes[id].revision;
      return !r || (inRange(r.prob) && (r.movedBy === null || (CORE_AGENTS.includes(r.movedBy) && r.movedBy !== id)));
    }),
  // Barbara (atlas) argues from the rules and base rates without the price, so her opening can't anchor on it.
  "Barbara doesn't quote the crowd price": (m) => {
    const cents = Math.round(m.marketProb * 100);
    const t = `${m.takes.atlas.headline} ${m.takes.atlas.body}`;
    return !new RegExp(`\\b${cents}(¢|\\s?cents?)`, "i").test(t) && !/\bcrowd (price|is at|has it)\b/i.test(t);
  },
  "consensus in range": (_, d) => inRange(d.consensus.prob) && d.consensus.confidence >= 0.45 && d.consensus.confidence <= 0.93,
};

const markets = (await listMarkets()).slice(0, limit);
console.log(`Evaluating ${markets.length} live markets with ${process.env.ANTHROPIC_MODEL ?? "claude-haiku-5-5"}…`);
const rows = [];
for (const market of markets) {
  const start = Date.now();
  let results;
  try {
    const m = await withLiveTakes(market);
    const d = buildDebate(m);
    results = Object.fromEntries(Object.entries(CHECKS).map(([name, check]) => {
      try { return [name, Boolean(check(m, d))]; } catch { return [name, false]; }
    }));
  } catch (err) {
    results = Object.fromEntries(Object.keys(CHECKS).map((name) => [name, false]));
    results.error = String(err?.message ?? err).slice(0, 200);
  }
  const seconds = (Date.now() - start) / 1000;
  rows.push({ id: market.id, question: market.question, seconds, ...results });
  const failed = Object.keys(CHECKS).filter((n) => !results[n]);
  console.log(`  ${failed.length ? "FAIL" : "ok  "} ${seconds.toFixed(1)}s  ${market.question.slice(0, 70)}${failed.length ? `  → ${failed.join("; ")}` : ""}`);
}

const passRates = Object.fromEntries(Object.keys(CHECKS).map((n) => [n, rows.filter((r) => r[n]).length / rows.length]));
const latencies = rows.map((r) => r.seconds).sort((a, b) => a - b);
const report = {
  at: new Date().toISOString(),
  model: process.env.ANTHROPIC_MODEL ?? "claude-haiku-5-5",
  markets: rows.length,
  pass_rates: passRates,
  median_seconds: latencies[Math.floor(latencies.length / 2)],
  rows,
};
writeFileSync(new URL("ml/reports/llm-eval.json", root), JSON.stringify(report, null, 2));
console.log("\nPass rate per check:");
for (const [n, r] of Object.entries(passRates)) console.log(`  ${(r * 100).toFixed(0).padStart(3)}%  ${n}`);
console.log(`Median ${report.median_seconds.toFixed(1)}s per market. Report: ml/reports/llm-eval.json`);
process.exit(Object.values(passRates).every((r) => r >= MIN_PASS) ? 0 : 1);
