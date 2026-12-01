import { neon } from "@neondatabase/serverless";
import type { DebateScript } from "./engine";
import type { Market } from "./types";

/**
 * Saved debates, read back from calibration_calls (every live debate is stored there, see recordCall).
 * Everything here fails soft: without a database, or before scripts/db/schema.sql adds the `script`
 * column, pages simply show no saved debates.
 */

const databaseUrl = process.env.DATABASE_URL;
const sql = databaseUrl ? neon(databaseUrl) : null;

export interface SavedDebate {
  at: string;
  script: DebateScript;
}

/** One past run of a market's debate, for "How the call moved". */
export interface PastRun {
  at: string;
  committee: number;
  crowd: number;
  official: boolean;
}

/** The latest debate on a market, as a recent run of it ended. */
export interface RecentDebate {
  id: string;
  question: string;
  platform: Market["platform"];
  at: string;
  committee: number;
  crowd: number;
  confidence: number | null;
  /** The specialists alone, before the crowd anchor (v2+ rows). */
  committeeAlone: number | null;
}

async function soft<T>(what: string, fallback: T, run: () => Promise<T>): Promise<T> {
  if (!sql) return fallback;
  try {
    return await run();
  } catch (err) {
    console.error(`[debates] ${what} failed (is scripts/db/schema.sql applied?):`, err);
    return fallback;
  }
}

/** The most recent saved debate on a market, or null. Scout is never in it: it's the same for every visitor. */
export const latestDebate = (marketId: string) =>
  soft<SavedDebate | null>("latest debate", null, async () => {
    const [row] = await sql!`
      SELECT called_at, script FROM calibration_calls
      WHERE market_id = ${marketId} AND script IS NOT NULL
      ORDER BY called_at DESC LIMIT 1`;
    return row ? { at: new Date(String(row.called_at)).toISOString(), script: row.script as DebateScript } : null;
  });

/** Every run on a market, newest first (at most 20). */
export const pastRuns = (marketId: string) =>
  soft<PastRun[]>("past runs", [], async () => {
    const rows = await sql!`
      SELECT called_at, committee, crowd, official FROM calibration_calls
      WHERE market_id = ${marketId}
      ORDER BY called_at DESC LIMIT 20`;
    return rows.map((r) => ({ at: new Date(String(r.called_at)).toISOString(), committee: Number(r.committee), crowd: Number(r.crowd), official: Boolean(r.official) }));
  });

/** Each market's latest run in the past `days`, newest first. */
export const recentDebates = (days = 14, limit = 40) =>
  soft<RecentDebate[]>("recent debates", [], async () => {
    const rows = await sql!`
      SELECT * FROM (
        SELECT DISTINCT ON (market_id) market_id, question, platform, called_at, committee, crowd, confidence, committee_alone
        FROM calibration_calls
        WHERE called_at > now() - make_interval(days => ${days})
        ORDER BY market_id, called_at DESC
      ) latest
      ORDER BY called_at DESC LIMIT ${limit}`;
    return rows.map((r) => ({
      id: String(r.market_id),
      question: String(r.question),
      platform: r.platform as Market["platform"],
      at: new Date(String(r.called_at)).toISOString(),
      committee: Number(r.committee),
      crowd: Number(r.crowd),
      confidence: r.confidence == null ? null : Number(r.confidence),
      committeeAlone: r.committee_alone == null ? null : Number(r.committee_alone),
    }));
  });
