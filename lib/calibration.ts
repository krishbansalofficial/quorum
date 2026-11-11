import { neon } from "@neondatabase/serverless";
import { resolution } from "./providers";
import type { Market } from "./types";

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

export async function recordCall(m: Market, committee: number): Promise<void> {
  await database()`
    INSERT INTO calibration_calls (market_id, platform, question, called_at, committee, crowd)
    VALUES (${m.id}, ${m.platform}, ${m.question}, ${new Date().toISOString()}, ${committee}, ${m.marketProb})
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
