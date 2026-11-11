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
  // Scout's number depends on the viewer's followed sources, so only the number is kept.
  if (revised.has("scout")) agents.scout = { revised: revised.get("scout")! };
  await database()`
    INSERT INTO calibration_calls (market_id, platform, question, called_at, committee, crowd, model, confidence, agents)
    VALUES (${m.id}, ${m.platform}, ${m.question}, ${new Date().toISOString()}, ${consensus.prob}, ${m.marketProb},
            ${model}, ${consensus.confidence}, ${JSON.stringify(agents)}::jsonb)
  `;
}

async function readCalls(): Promise<Call[]> {
  const rows = await database()`
    SELECT market_id AS id, platform, question, called_at AS at, committee, crowd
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
  }));
}

export const brier = (pairs: { p: number; o: 0 | 1 }[]) =>
  pairs.length ? pairs.reduce((s, { p, o }) => s + (p - o) ** 2, 0) / pairs.length : null;

export async function calibrationReport(): Promise<CalibrationReport> {
  const calls = await readCalls();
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
    calls: calls.length,
    resolved,
    pending,
    committeeBrier: brier(resolved.map((c) => ({ p: c.committee, o: c.outcome }))),
    crowdBrier: brier(resolved.map((c) => ({ p: c.crowd, o: c.outcome }))),
  };
}
