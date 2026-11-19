import { neon } from "@neondatabase/serverless";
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

