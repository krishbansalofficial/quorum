/**
 * The forecasting maths, in one place and free of imports so scripts/check-forecast.mjs can test it.
 * Each function names its source; the How it works page describes the same formulas, and nothing
 * there should claim more than this file does.
 */

/** Which version of the method produced a logged call. Bump it whenever the maths changes. */
export const METHOD_VERSION = "v3-argued";

/**
 * Before any market resolves, the crowd's price and the committee count equally in the final call. The record
 * then moves this weight (lib/calibration.ts): the committee only pulls away from the market as far as it has earned.
 */
export const CROWD_PRIOR = 0.5;

/** Resolved markets the current method needs before the site says it out-scores the crowd. */
export const PROVEN_AFTER = 20;

/** Probabilities are kept inside [1%, 99%]: at exactly 0 or 1 the log-odds are infinite. */
export const clampP = (p: number) => Math.min(0.99, Math.max(0.01, p));

/** Log-odds: log(p / (1 − p)). 50% is 0, 90% is about +2.2, 10% about −2.2. */
export const logit = (p: number) => Math.log(clampP(p) / (1 - clampP(p)));

/** The inverse of logit. */
export const sigmoid = (x: number) => 1 / (1 + Math.exp(-x));

/**
 * Logarithmic opinion pooling: a weighted average in log-odds, mapped back to a probability.
 * The standard way to combine probability forecasts (Genest & Zidek 1986; Satopää et al. 2014): unlike a
 * plain average it treats a move from 1% to 5% as large and one from 48% to 52% as small, and it doesn't
 * drag every combination toward 50%. Weights need not sum to 1; they are normalised here.
 */
export function logPool(items: { p: number; w: number }[]): number {
  const total = items.reduce((s, i) => s + i.w, 0);
  if (!items.length || total <= 0) return 0.5;
  return sigmoid(items.reduce((s, i) => s + (i.w / total) * logit(i.p), 0));
}

/**
 * One DeGroot update (DeGroot 1974): a challenged agent moves a fraction `pull` of the way toward the group
 * mean. Done in log-odds, so near-certain calls move less than open ones, as they should.
 */
export function degrootStep(p: number, groupMean: number, pull: number): number {
  return sigmoid(logit(p) + pull * (logit(groupMean) - logit(p)));
}

/** The group mean in log-odds (the unweighted log pool). */
export const logitMean = (ps: number[]) => logPool(ps.map((p) => ({ p, w: 1 })));

/** Standard deviation of the calls in log-odds: how far apart the agents are, comparable near 5% and near 50%. */
export function logitSpread(ps: number[]): number {
  if (ps.length < 2) return 0;
  const xs = ps.map(logit);
  const m = xs.reduce((s, x) => s + x, 0) / xs.length;
  return Math.sqrt(xs.reduce((s, x) => s + (x - m) ** 2, 0) / xs.length);
}

/**
 * Agreement score shown as "confidence". A heuristic, not a probability: it falls as the agents' calls
 * spread apart in log-odds. 0.8 per unit of spread keeps it on the same scale as the original formula
 * (0.95 − 3.2·σ in probability terms) for calls near 50%.
 */
export const agreement = (ps: number[]) => Math.min(0.93, Math.max(0.45, 0.95 - 0.8 * logitSpread(ps)));

/**
 * Constant-hazard reading of a "will X happen by date T" price (an exponential waiting time): if the crowd
 * gives p for T days, it implies a daily hazard λ = −ln(1 − p) / T, and so a chance of 1 − e^(−7λ) for the
 * next week. Lets the quant compare the price with how often such events actually happen per day.
 */
export function impliedHazard(p: number, days: number): { perDay: number; nextWeek: number } | null {
  if (!(days > 0)) return null;
  const perDay = -Math.log(1 - clampP(p)) / days;
  return { perDay, nextWeek: 1 - Math.exp(-7 * perDay) };
}

/** Standard deviation of day-to-day changes in log-odds: how jumpy the crowd has been. */
export function logitVolatility(prices: number[]): number | null {
  const steps = prices.slice(1).map((p, i) => logit(p) - logit(prices[i]));
  if (steps.length < 5) return null;
  const m = steps.reduce((s, x) => s + x, 0) / steps.length;
  return Math.sqrt(steps.reduce((s, x) => s + (x - m) ** 2, 0) / steps.length);
}

/** Order-flow imbalance near the price: +1 all buyers, −1 all sellers. */
export const bookImbalance = (bidDepth: number, askDepth: number) =>
  bidDepth + askDepth > 0 ? (bidDepth - askDepth) / (bidDepth + askDepth) : 0;

/** Exponential recency weight: a headline `ageHours` old counts 0.5^(age / halfLife). */
export const recencyWeight = (ageHours: number, halfLifeHours = 72) => 0.5 ** (Math.max(0, ageHours) / halfLifeHours);

/** Brier score: mean squared error of probability forecasts against 0/1 outcomes (Brier 1950). Lower is better. */
export const brier = (pairs: { p: number; o: 0 | 1 }[]) =>
  pairs.length ? pairs.reduce((s, { p, o }) => s + (p - o) ** 2, 0) / pairs.length : null;

/**
 * Inverse-Brier weights shrunk toward priors: each forecaster's weight ∝ 1 / max(Brier, floor), then blended
 * with the prior weights as if the priors were worth `priorStrength` resolved markets. With no record the
 * priors are returned unchanged; with a long record the record dominates.
 */
export function shrunkInverseBrier(
  scores: Record<string, number>,
  prior: Record<string, number>,
  n: number,
  priorStrength: number,
): Record<string, number> {
  const ids = Object.keys(prior);
  if (!n) return { ...prior };
  const skill = ids.map((id) => 1 / Math.max(scores[id], 0.01));
  const total = skill.reduce((a, b) => a + b, 0);
  return Object.fromEntries(ids.map((id, i) => [id, (priorStrength * prior[id] + n * (skill[i] / total)) / (priorStrength + n)]));
}

// ---------- Disagreement with the market, and what a trade on it would pay ----------

export type Lean = { side: "YES" | "NO"; tier: "slightly" | "clearly" | "strongly"; logitGap: number; pointsGap: number };

/**
 * How far the specialists are from the crowd, measured in log-odds so that 2% vs 10% counts as a real gap and
 * 48% vs 56% as a small one. Shown only past both thresholds; the tier names the size of the gap.
 */
export function lean(specialists: number, crowd: number): Lean | null {
  const logitGap = logit(specialists) - logit(crowd);
  const pointsGap = Math.abs(specialists - crowd);
  if (Math.abs(logitGap) < 0.75 || pointsGap < 0.08) return null;
  const size = Math.abs(logitGap);
  return { side: logitGap > 0 ? "YES" : "NO", tier: size < 1.5 ? "slightly" : size < 2.5 ? "clearly" : "strongly", logitGap: size, pointsGap };
}

/**
 * Kalshi's published trading fee, estimated per fill as 0.07 × contracts × price × (1 − price), rounded up to
 * the cent. Polymarket charges no trading fee on most markets. An estimate: the platforms set the real fee.
 */
export function tradeFee(contracts: number, price: number, model: "kalshi" | "none"): number {
  if (model === "none" || contracts <= 0) return 0;
  return Math.ceil(0.07 * contracts * price * (1 - price) * 100 - 1e-9) / 100;
}

export type Fill = { contracts: number; spent: number; avgPrice: number; fees: number; unspent: number };

/** Buys whole $1 contracts from the cheapest offers up, spending at most `stake` on contracts (fees on top). */
export function fillOrder(offers: { price: number; size: number }[], stake: number, feeModel: "kalshi" | "none"): Fill {
  let left = stake;
  let contracts = 0;
  let spent = 0;
  let fees = 0;
  for (const o of offers) {
    const n = Math.min(o.size, Math.floor((left + 1e-9) / o.price));
    if (n <= 0) break;
    contracts += n;
    spent += n * o.price;
    fees += tradeFee(n, o.price, feeModel);
    left -= n * o.price;
  }
  return { contracts, spent, avgPrice: contracts ? spent / contracts : 0, fees, unspent: Math.max(0, stake - spent) };
}

/** Expected profit of a filled order if its side wins with probability `p`: p × payout − cost. */
export const expectedProfit = (fill: Fill, p: number) => p * fill.contracts - fill.spent - fill.fees;

/** Simple yearly rate of a profit over a holding period (no compounding), for comparing long lock-ups. */
export const perYear = (profit: number, cost: number, days: number) => (cost > 0 && days > 0 ? (profit / cost) * (365 / days) : null);

/** How far an argued revision may go: this share of the way to the furthest colleague on that side. */
export const MAX_MOVE = 2 / 3;

/**
 * Caps an agent's own round-3 revision, in log-odds. It may only move within the range spanned by its opening
 * and its colleagues' openings (no overshooting past everyone), and at most MAX_MOVE of the way to the furthest
 * colleague on the side it moves toward. So one forceful agent can't flip the call, and nobody can leave the room.
 */
export function boundedRevision(before: number, proposed: number, others: number[], maxMove = MAX_MOVE): number {
  const b = logit(before);
  const want = logit(proposed);
  const lo = Math.min(b, ...others.map(logit));
  const hi = Math.max(b, ...others.map(logit));
  const limit = want >= b ? b + maxMove * (hi - b) : b - maxMove * (b - lo);
  return sigmoid(want >= b ? Math.min(want, limit) : Math.max(want, limit));
}
