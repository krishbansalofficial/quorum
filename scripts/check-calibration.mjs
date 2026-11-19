// Self-check for calibration scoring. Run: npm run check:calibration — no database, no network.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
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

// Fake Postgres: remembers inserts, returns `rows` for selects.
const inserted = [];
let rows = [];
mock.module("@neondatabase/serverless", {
  namedExports: {
    neon: () => (strings, ...values) => {
      if (strings.join("?").includes("INSERT")) inserted.push(values);
      return Promise.resolve(strings.join("?").includes("SELECT") ? rows : []);
    },
  },
});
const outcomes = { a: 1, b: 0 };
mock.module(new URL("lib/providers.ts", root).href, { namedExports: { resolution: async (id) => outcomes[id] ?? null } });

process.env.DATABASE_URL = "postgres://fake";
const { calibrationReport, firstCallPerMarket, recordCall } = await import("../lib/calibration.ts");

const call = (id, at, committee) => ({ id, platform: "Polymarket", question: id, called_at: at, at, committee, crowd: 0.5, agents: null });

// Only each market's first call counts.
assert.deepEqual(
  firstCallPerMarket([call("a", "1", 0.9), call("b", "2", 0.2), call("a", "3", 0.1)]).map((c) => c.committee),
  [0.9, 0.2],
);

rows = [call("a", "2026-11-01", 0.9), call("a", "2026-11-05", 0.1), call("b", "2026-11-02", 0.2), call("c", "2026-11-03", 0.6)];
const r = await calibrationReport();
assert.equal(r.calls, 4, "every call is still counted as logged");
assert.equal(r.resolved.length, 2);
assert.equal(r.pending.length, 1);
// (0.9-1)^2 = 0.01 and (0.2-0)^2 = 0.04, mean 0.025; the later 0.1 call on "a" is ignored.
assert.ok(Math.abs(r.committeeBrier - 0.025) < 1e-9);

// With Scout active, the logged committee is the Scout-free number.
const market = { id: "a", platform: "Polymarket", question: "q", marketProb: 0.5, takes: {} };
await recordCall(market, { prob: 0.7, withoutSourcesProb: 0.6, confidence: 0.8, weights: [] }, "m");
await recordCall(market, { prob: 0.7, confidence: 0.8, weights: [] }, "m");
assert.equal(inserted[0][4], 0.6);
assert.equal(inserted[1][4], 0.7);

console.log("calibration: all checks passed");
