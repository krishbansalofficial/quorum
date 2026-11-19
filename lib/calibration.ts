import { neon } from "@neondatabase/serverless";
import { AGENTS } from "./agents";
import { resolution } from "./providers";
import type { AgentId, ConsensusResult, Market } from "./types";

const databaseUrl = process.env.DATABASE_URL;
const sql = databaseUrl ? neon(databaseUrl) : null;

export interface Call {
  id: string;
  platform: Market["platform"];
  question: string;
  at: string;
  committee: number;
  crowd: number;
  /** Per-agent opening and revised probabilities, for the debate ablation. Missing on early rows. */
  agents?: Record<string, { opening?: number; revised?: number | null }>;
}

export interface ScoredCall extends Call {
  outcome: 0 | 1;
}

export interface CalibrationReport {
  calls: number;
  resolved: ScoredCall[];
  pending: Call[];
  committeeBrier: number | null;
  crowdBrier: number | null;
  /** Debate ablation on resolved calls that logged agents: does arguing beat averaging the openings? */
  ablation: { calls: number; openingMean: number | null; revisedMean: number | null; committee: number | null; crowd: number | null; perAgent: Record<string, number | null> };
  /** Consensus weights learned from resolved calls, next to the hand-set priors in lib/agents.ts. */
  weights: LearnedWeights;
}

export interface LearnedWeights {
  /** Resolved calls with all four agents' numbers: how much evidence the learned weights rest on. */
  n: number;
  prior: Record<string, number>;
  /** What the record alone says (inverse Brier, normalised). Null with no resolved calls. */
  fromRecord: Record<string, number> | null;
  /** The weights debates use: the priors blended toward the record as resolved calls accumulate. */
  used: Record<string, number>;
}

function database(): NonNullable<typeof sql> {
  if (!sql) throw new Error("DATABASE_URL is not set; calibration storage is unavailable");
  return sql;
}

/**
 * Logs one committee call. `m` must carry the takes the committee argued from: they are the only
 * LLM-written part of a debate, so the rest (revisions, consensus) can be rebuilt from them later.
 */
export async function recordCall(m: Market, consensus: ConsensusResult, model: string): Promise<void> {
  const revised = new Map(consensus.weights.map((w) => [w.agent, w.prob]));
  const agents: Record<string, unknown> = Object.fromEntries(
    Object.entries(m.takes ?? {}).map(([id, t]) => [
      id,
      { opening: t.prob, revised: revised.get(id as AgentId) ?? null, headline: t.headline, body: t.body, evidence: t.evidence, challenge: t.challenge },
    ]),
  );
  // Scout's number depends on the viewer's followed sources, so only the number is kept,
  // and the committee is logged without Scout so every viewer's call is the same forecast.
  if (revised.has("scout")) agents.scout = { revised: revised.get("scout")! };
  await database()`
    INSERT INTO calibration_calls (market_id, platform, question, called_at, committee, crowd, model, confidence, agents)
    VALUES (${m.id}, ${m.platform}, ${m.question}, ${new Date().toISOString()}, ${consensus.withoutSourcesProb ?? consensus.prob}, ${m.marketProb},
            ${model}, ${consensus.confidence}, ${JSON.stringify(agents)}::jsonb)
  `;
}

async function readCalls(): Promise<Call[]> {
  const rows = await database()`
    SELECT market_id AS id, platform, question, called_at AS at, committee, crowd, agents
    FROM calibration_calls
    ORDER BY called_at ASC
  `;
  return rows.map((row) => ({
    id: String(row.id),
    platform: row.platform as Market["platform"],
    question: String(row.question),
    at: new Date(String(row.at)).toISOString(),
    committee: Number(row.committee),
    crowd: Number(row.crowd),
    agents: (row.agents ?? undefined) as Call["agents"],
  }));
}

export const brier = (pairs: { p: number; o: 0 | 1 }[]) =>
  pairs.length ? pairs.reduce((s, { p, o }) => s + (p - o) ** 2, 0) / pairs.length : null;

/**
 * Keeps each market's earliest call. A market debated five times would otherwise count five times,
 * and later calls have seen more of the answer. Expects calls sorted oldest first.
 */
export function firstCallPerMarket(calls: Call[]): Call[] {
  const seen = new Set<string>();
  return calls.filter((c) => !seen.has(c.id) && seen.add(c.id));
}

export async function calibrationReport(): Promise<CalibrationReport> {
  const all = await readCalls();
  const calls = firstCallPerMarket(all);
  const ids = [...new Set(calls.map((c) => c.id))];
  const outcomes = new Map(await Promise.all(ids.map(async (id) => [id, await resolution(id)] as const)));
  const resolved: ScoredCall[] = [];
  const pending: Call[] = [];
  for (const c of calls) {
    const o = outcomes.get(c.id);
    if (o === 0 || o === 1) resolved.push({ ...c, outcome: o });
    else pending.push(c);
  }
  return {
    calls: all.length,
    resolved,
    pending,
    committeeBrier: brier(resolved.map((c) => ({ p: c.committee, o: c.outcome }))),
    crowdBrier: brier(resolved.map((c) => ({ p: c.crowd, o: c.outcome }))),
    ablation: ablation(resolved),
    weights: learnWeights(resolved),
  };
}

const CORE = ["quinn", "mara", "atlas", "rhea"];
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN);

/** Brier scores for each way of combining the agents, on the same resolved calls. */
export function ablation(resolved: ScoredCall[]): CalibrationReport["ablation"] {
  const rows = resolved.filter((c) => c.agents && CORE.every((id) => typeof c.agents![id]?.opening === "number"));
  const score = (f: (c: ScoredCall) => number) => brier(rows.map((c) => ({ p: f(c), o: c.outcome })).filter(({ p }) => Number.isFinite(p)));
  return {
    calls: rows.length,
    openingMean: score((c) => mean(CORE.map((id) => c.agents![id].opening!))),
    revisedMean: score((c) => mean(CORE.map((id) => c.agents![id].revised ?? NaN).filter(Number.isFinite))),
    committee: score((c) => c.committee),
    crowd: score((c) => c.crowd),
    perAgent: Object.fromEntries(CORE.map((id) => [id, score((c) => c.agents![id].opening!)])),
  };
}

/**
 * How many resolved markets the hand-set priors count as. With few results the weights stay near the
 * priors; at PRIOR_STRENGTH resolved calls the record and the priors count equally.
 */
export const PRIOR_STRENGTH = 20;

/**
 * Learns consensus weights from each agent's track record: weight ∝ 1 / Brier (an agent half as wrong
 * gets twice the say), shrunk toward the priors by PRIOR_STRENGTH. Weights sum to 1 over the core agents.
 * Scout is left out: its number depends on each viewer's sources, so it has no shared record.
 */
export function learnWeights(resolved: ScoredCall[]): LearnedWeights {
  const prior = Object.fromEntries(CORE.map((id) => [id, AGENTS[id as AgentId].weight]));
  const final = (c: ScoredCall, id: string) => c.agents?.[id]?.revised ?? c.agents?.[id]?.opening;
  const rows = resolved.filter((c) => CORE.every((id) => Number.isFinite(final(c, id))));
  const n = rows.length;
  if (!n) return { n, prior, fromRecord: null, used: prior };
  // Floor at 0.01 so one lucky streak can't take all the weight.
  const skill = CORE.map((id) => 1 / Math.max(brier(rows.map((c) => ({ p: final(c, id)!, o: c.outcome })))!, 0.01));
  const total = skill.reduce((a, b) => a + b, 0);
  const fromRecord = Object.fromEntries(CORE.map((id, i) => [id, skill[i] / total]));
  const used = Object.fromEntries(CORE.map((id) => [id, (PRIOR_STRENGTH * prior[id] + n * fromRecord[id]) / (PRIOR_STRENGTH + n)]));
  return { n, prior, fromRecord, used };
}

let cached: { at: number; weights: Promise<Record<string, number>> } | null = null;

/** The learned weights for debates, recomputed at most hourly. Falls back to the priors if anything fails. */
export function currentWeights(): Promise<Record<string, number>> {
  if (!sql) return Promise.resolve(Object.fromEntries(CORE.map((id) => [id, AGENTS[id as AgentId].weight])));
  if (!cached || Date.now() - cached.at > 3600e3) {
    const weights = calibrationReport()
      .then((r) => r.weights.used)
      .catch((err) => {
        console.error("[calibration] learning weights failed, using priors:", err);
        cached = null;
        return Object.fromEntries(CORE.map((id) => [id, AGENTS[id as AgentId].weight]));
      });
    cached = { at: Date.now(), weights };
  }
  return cached.weights;
}
