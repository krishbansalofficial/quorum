import { appendFile, mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { resolution } from "./providers";
import type { Market } from "./types";

/**
 * Calibration tracking: every committee call on a live market is logged next to the
 * crowd's price at that moment. Once the market resolves, both are scored with the
 * Brier score (mean squared error against the 0/1 outcome; lower is better, and
 * always saying 50% scores 0.25).
 *
 * ponytail: an append-only JSONL file, so it only persists on a machine with a writable
 * disk (local dev, a VM). Upgrade: a database table when this is deployed serverless.
 */

const LOG = path.join(process.cwd(), "data", "calls.jsonl");

export interface Call {
  id: string;
  platform: Market["platform"];
  question: string;
  at: string; // ISO time of the debate
  committee: number; // committee's YES probability
  crowd: number; // crowd's YES price at the same moment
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

/** Appends one call to the log. Never throws: a read-only disk just means no tracking. */
export async function recordCall(m: Market, committee: number): Promise<void> {
  const call: Call = { id: m.id, platform: m.platform, question: m.question, at: new Date().toISOString(), committee, crowd: m.marketProb };
  try {
    await mkdir(path.dirname(LOG), { recursive: true });
    await appendFile(LOG, JSON.stringify(call) + "\n");
  } catch (err) {
    console.error("[calibration] could not record call:", err);
  }
}

async function readCalls(): Promise<Call[]> {
  try {
    const text = await readFile(LOG, "utf8");
    return text.split("\n").flatMap((line) => {
      try {
        return line.trim() ? [JSON.parse(line) as Call] : [];
      } catch {
        return []; // a half-written line from a crash should not hide the rest
      }
    });
  } catch {
    return []; // no log yet
  }
}

export const brier = (pairs: { p: number; o: 0 | 1 }[]) =>
  pairs.length ? pairs.reduce((s, { p, o }) => s + (p - o) ** 2, 0) / pairs.length : null;

/** Scores every logged call whose market has resolved. Each call counts, so re-running a debate adds a data point. */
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
