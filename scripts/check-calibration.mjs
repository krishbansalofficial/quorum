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
const { calibrationReport, firstCallPerMarket, recordCall, learnWeights, PRIOR_STRENGTH } = await import("../lib/calibration.ts");
const { buildDebate } = await import("../lib/engine.ts");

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

// ---------- Learned weights ----------
const close = (a, b, eps = 1e-9) => Math.abs(a - b) < eps;
const sum = (o) => Object.values(o).reduce((a, b) => a + b, 0);
const PRIOR = { quinn: 0.3, mara: 0.25, atlas: 0.25, rhea: 0.2 };
// A resolved call where each agent said `p[id]` (revised) and the market resolved `o`.
const scored = (o, p, i = 0) => ({ id: `m${i}`, outcome: o, committee: 0.5, crowd: 0.5,
  agents: Object.fromEntries(Object.entries(p).map(([id, v]) => [id, { opening: 0.5, revised: v }])) });

// No resolved calls: the priors, untouched.
let w = learnWeights([]);
assert.equal(w.n, 0);
assert.equal(w.fromRecord, null);
assert.deepEqual(w.used, PRIOR);

// The report carries them.
assert.deepEqual(r.weights.used, PRIOR, "report with no agent data uses priors");

// Gilbert is always right-ish, Glenn always wrong-ish: Gilbert gains weight, Glenn loses it.
const good = (o) => (o ? 0.9 : 0.1), bad = (o) => (o ? 0.3 : 0.7);
const history = Array.from({ length: 10 }, (_, i) => {
  const o = i % 2;
  return scored(o, { quinn: good(o), mara: 0.5, atlas: 0.5, rhea: bad(o) }, i);
});
w = learnWeights(history);
assert.equal(w.n, 10);
assert.ok(close(sum(w.used), 1) && close(sum(w.fromRecord), 1), "weights sum to 1");
assert.ok(w.fromRecord.quinn > w.fromRecord.mara && w.fromRecord.mara > w.fromRecord.rhea, "better Brier, more weight");
// Brier: quinn 0.01, mara 0.25, rhea 0.49 → inverse-Brier ratio quinn:mara = 25:1.
assert.ok(close(w.fromRecord.quinn / w.fromRecord.mara, 25, 1e-6));
// Shrinkage: 10 results against a prior worth 20 → one third of the way from prior to record.
for (const id of Object.keys(PRIOR)) {
  assert.ok(close(w.used[id], PRIOR[id] + (w.fromRecord[id] - PRIOR[id]) * (10 / (10 + PRIOR_STRENGTH))), id);
  const [lo, hi] = [Math.min(PRIOR[id], w.fromRecord[id]), Math.max(PRIOR[id], w.fromRecord[id])];
  assert.ok(w.used[id] >= lo - 1e-12 && w.used[id] <= hi + 1e-12, `${id} lies between prior and record`);
}

// Lots of evidence: the record dominates.
w = learnWeights(Array.from({ length: 2000 }, (_, i) => history[i % 10]));
assert.ok(Math.abs(w.used.quinn - w.fromRecord.quinn) < 0.01);

// A perfect agent (Brier 0) is floored, not infinite; no NaN anywhere.
w = learnWeights([scored(1, { quinn: 1, mara: 0.5, atlas: 0.5, rhea: 0.5 })]);
assert.ok(Object.values(w.used).every(Number.isFinite));
assert.ok(close(w.fromRecord.quinn / w.fromRecord.mara, 25, 1e-6), "Brier floored at 0.01 (0.25/0.01 = 25)");

// Calls missing an agent's number, or with no agent data (early rows), are skipped.
w = learnWeights([{ ...scored(1, { quinn: 0.9, mara: 0.5, atlas: 0.5 }) }, { id: "x", outcome: 1, committee: 0.5, crowd: 0.5 }]);
assert.equal(w.n, 0);
assert.deepEqual(w.used, PRIOR);
// Revised missing falls back to the opening number.
w = learnWeights([{ id: "y", outcome: 1, committee: 0.5, crowd: 0.5, agents: { quinn: { opening: 0.9, revised: null }, mara: { opening: 0.5 }, atlas: { opening: 0.5 }, rhea: { opening: 0.5 } } }]);
assert.equal(w.n, 1);

// ---------- The engine uses them ----------
const take = (prob, to) => ({ prob, headline: "h", body: "b", evidence: [], challenge: { to, text: "t" } });
const mkt = { id: "live-1", platform: "Polymarket", question: "q", marketProb: 0.5, summary: "s",
  takes: { quinn: take(0.9, "rhea"), mara: take(0.5, "quinn"), atlas: take(0.5, "quinn"), rhea: take(0.1, "quinn") } };
const base = buildDebate(mkt).consensus;
const tilted = buildDebate(mkt, { weights: { quinn: 0.7, mara: 0.1, atlas: 0.1, rhea: 0.1 } }).consensus;
assert.ok(tilted.prob > base.prob, `more weight on the bullish agent raises the call (${base.prob} -> ${tilted.prob})`);
assert.ok(close(sum(Object.fromEntries(tilted.weights.map((x) => [x.agent, x.weight]))), 1));
assert.deepEqual(buildDebate(mkt, { weights: PRIOR }).consensus, base, "prior weights reproduce the default exactly");

// v3 argued revisions: the agent's own number is used, capped, and its reason shown.
const argued = (prob, rev, movedBy = null) => ({ ...take(prob, "quinn"), revision: { prob: rev, text: "because", movedBy } });
const live = { ...mkt, live: true, takes: { quinn: { ...argued(0.2, 0.2), challenge: { to: "atlas", text: "t" } }, mara: argued(0.2, 0.2), atlas: argued(0.05, 0.6, "quinn"), rhea: argued(0.21, 0.15, "atlas") } };
const r3 = Object.fromEntries(buildDebate(live).rounds[2].messages.map((m) => [m.agent, m]));
assert.ok(r3.atlas.prob > 0.05 && r3.atlas.prob < 0.21, `capped below the furthest colleague (${r3.atlas.prob})`);
assert.equal(r3.atlas.text, "because");
assert.equal(r3.atlas.replyTo, "quinn", "shown as persuaded by its colleague");
assert.equal(r3.rhea.prob, 0.15, "a move within the cap is kept");
assert.equal(r3.mara.prob, 0.2);
assert.equal(r3.mara.replyTo, undefined, "holding isn't shown as persuaded");

console.log("calibration: all checks passed");
