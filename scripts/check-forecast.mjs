// Self-check for the forecasting maths in lib/forecast.ts. Run: npm run check:forecast
import assert from "node:assert/strict";
import {
  agreement, bookImbalance, boundedRevision, brier, degrootStep, expectedProfit, fillOrder, impliedHazard, lean, logit, logitMean, logitSpread,
  logitVolatility, logPool, perYear, recencyWeight, shrunkInverseBrier, sigmoid, tradeFee,
} from "../lib/forecast.ts";

const near = (a, b, eps = 1e-6, msg) => assert.ok(Math.abs(a - b) < eps, msg ?? `${a} ≈ ${b}`);

// logit and sigmoid are inverses; 50% is 0 log-odds; extremes are clamped, not infinite.
near(sigmoid(logit(0.3)), 0.3);
near(logit(0.5), 0);
assert.ok(Number.isFinite(logit(0)) && Number.isFinite(logit(1)));

// Log pooling: equal weights on symmetric calls give 50%; weights normalise; one forecaster returns itself.
near(logPool([{ p: 0.2, w: 1 }, { p: 0.8, w: 1 }]), 0.5);
near(logPool([{ p: 0.2, w: 2 }, { p: 0.8, w: 2 }]), 0.5);
near(logPool([{ p: 0.7, w: 3 }]), 0.7);
// Unlike a plain average, pooling two 5% and one 50% stays well below the 20% arithmetic mean.
assert.ok(logPool([{ p: 0.05, w: 1 }, { p: 0.05, w: 1 }, { p: 0.5, w: 1 }]) < 0.15);
near(logPool([]), 0.5);

// DeGroot: pull 0 holds, pull 1 lands on the mean, and moves are smaller near the extremes.
near(degrootStep(0.3, 0.6, 0), 0.3);
near(degrootStep(0.3, 0.6, 1), 0.6);
const moveOpen = degrootStep(0.5, 0.6, 0.4) - 0.5;
const moveExtreme = degrootStep(0.02, 0.03, 0.4) - 0.02;
assert.ok(moveExtreme < moveOpen, "near-certain calls move less in probability terms");
near(logitMean([0.2, 0.8]), 0.5);

// Spread and agreement: identical calls agree fully (capped at 93%); spreading them lowers it, floored at 45%.
near(logitSpread([0.4, 0.4, 0.4]), 0);
near(agreement([0.4, 0.4, 0.4]), 0.93);
assert.ok(agreement([0.3, 0.5, 0.7]) < agreement([0.45, 0.5, 0.55]));
near(agreement([0.02, 0.98]), 0.45);

// Hazard: 50% over 7 days is ln 2 / 7 per day and exactly 50% for the next week; no horizon, no reading.
near(impliedHazard(0.5, 7).perDay, Math.log(2) / 7);
near(impliedHazard(0.5, 7).nextWeek, 0.5);
assert.equal(impliedHazard(0.5, 0), null);

// Volatility needs a few days; a flat series has none.
assert.equal(logitVolatility([0.5, 0.5, 0.5]), null);
near(logitVolatility([0.4, 0.4, 0.4, 0.4, 0.4, 0.4]), 0);

near(bookImbalance(3, 1), 0.5);
near(bookImbalance(0, 0), 0);
near(recencyWeight(0), 1);
near(recencyWeight(72), 0.5);
near(recencyWeight(144), 0.25);

near(brier([{ p: 1, o: 1 }, { p: 0, o: 0 }]), 0);
near(brier([{ p: 0.5, o: 1 }]), 0.25);
assert.equal(brier([]), null);

// Shrinkage: no record returns the priors; equal scores keep equal priors; a better scorer gains weight.
assert.deepEqual(shrunkInverseBrier({ a: 0.2, b: 0.2 }, { a: 0.5, b: 0.5 }, 0, 20), { a: 0.5, b: 0.5 });
near(shrunkInverseBrier({ a: 0.2, b: 0.2 }, { a: 0.5, b: 0.5 }, 10, 20).a, 0.5);
const w = shrunkInverseBrier({ a: 0.1, b: 0.3 }, { a: 0.5, b: 0.5 }, 20, 20);
assert.ok(w.a > 0.5 && w.a < 0.75, `better forecaster gains weight, shrunk halfway: ${w.a}`);
near(w.a + w.b, 1);

// Lean: small gaps show nothing; the Millennium example (2% vs 51%) is a strong NO; direction follows the gap.
assert.equal(lean(0.5, 0.52), null);
assert.equal(lean(0.04, 0.06), null, "big in log-odds but under 8 points: hidden");
assert.deepEqual([lean(0.02, 0.51).side, lean(0.02, 0.51).tier], ["NO", "strongly"]);
assert.deepEqual([lean(0.65, 0.45).side, lean(0.65, 0.45).tier], ["YES", "slightly"]);

// Fees: Kalshi 0.07·C·P·(1−P) rounded up to the cent; none elsewhere.
near(tradeFee(100, 0.5, "kalshi"), 1.75);
near(tradeFee(1, 0.5, "kalshi"), 0.02);
near(tradeFee(100, 0.5, "none"), 0);

// Filling: walks the offers cheapest first, whole contracts only, and reports what the book couldn't take.
const book = [{ price: 0.54, size: 200 }, { price: 0.61, size: 5 }];
let f = fillOrder(book, 100, "none");
assert.equal(f.contracts, 185);
near(f.spent, 99.9);
f = fillOrder(book, 200, "none");
assert.equal(f.contracts, 205);
near(f.spent, 200 * 0.54 + 5 * 0.61);
assert.ok(f.unspent > 0, "a thin book leaves money unspent");
near(expectedProfit(fillOrder([{ price: 0.5, size: 1000 }], 100, "none"), 0.5), 0, 1e-9, "a fair price has zero expected profit");
near(perYear(10, 100, 365), 0.1);
assert.equal(perYear(10, 0, 365), null);

// Argued revisions: capped at two-thirds of the way to the furthest colleague on that side, never past them.
near(boundedRevision(0.05, 0.05, [0.2, 0.2, 0.21]), 0.05, 1e-9, "holding stays put");
near(logit(boundedRevision(0.05, 0.9, [0.2, 0.2, 0.21])), logit(0.05) + (2 / 3) * (logit(0.21) - logit(0.05)), 1e-9, "a big ask is capped");
near(boundedRevision(0.05, 0.1, [0.2, 0.21]), 0.1, 1e-9, "a small move within the cap is kept");
near(boundedRevision(0.2, 0.01, [0.05, 0.3]), boundedRevision(0.2, 0.0001, [0.05, 0.3]), 1e-9, "can't go past the lowest colleague");
near(boundedRevision(0.5, 0.9, [0.3, 0.4]), 0.5, 1e-9, "no colleague above: can't move up");

console.log("forecast maths: all checks passed");
