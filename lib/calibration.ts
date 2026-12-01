import { neon } from "@neondatabase/serverless";
import { AGENTS } from "./agents";
import { brier, CROWD_PRIOR, METHOD_VERSION, PROVEN_AFTER, shrunkInverseBrier } from "./forecast";
import { resolution } from "./providers";
import type { DebateScript } from "./engine";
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
  /** Method version (lib/forecast.ts). Rows logged before versions existed are "v1-linear". */
  method?: string;
  /** The specialists' pooled call before the crowd anchor (v2+). On v1 rows the committee number is that call. */
  committeeAlone?: number;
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
  /** How much the crowd's price counts in the final call, learned from resolved markets. */
  crowd: CrowdWeight;
  /** Scores per method version, so calls made before and after a change in the maths aren't mixed up. */
  byMethod: { method: string; resolved: number; committeeBrier: number | null; crowdBrier: number | null }[];
  /** The committee's tendencies, as Glenn reads them before each live debate. */
  record: TrackRecord;
}

export interface CrowdWeight {
  /** Resolved markets it rests on. */
  n: number;
  prior: number;
  /** What the record alone says (inverse Brier of committee vs crowd). Null with nothing resolved. */
  fromRecord: number | null;
  used: number;
}

export interface TrackRecord {
  /** Markets logged (first call each) and how many resolved. */
  markets: number;
  resolved: number;
  /** Mean of committee − crowd across all logged markets, in probability points: negative = leans "no". */
  meanEdge: number | null;
  /** Share of logged markets where the committee sat below the crowd. */
  shareBelowCrowd: number | null;
  committeeBrier: number | null;
  crowdBrier: number | null;
  /** Resolved YES markets where the committee was below the crowd: the cost of leaning "no". */
  missedYes: number;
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

/** Who ran a debate, and the Scout-free script to show other visitors. */
export interface RunInfo {
  userId?: number | null;
  /** Counts on /calibration: forward tests and admin runs. Everyone else's runs are saved but not scored. */
  official?: boolean;
  script?: DebateScript;
}

/**
 * Logs one committee call. `m` must carry the takes the committee argued from: they are the only
 * LLM-written part of a debate, so the rest (revisions, consensus) can be rebuilt from them later.
 * `run.script` is the whole debate as shown, kept so the market page can show it without a re-run
 * (rebuilding would use whatever weights are current then, not the ones the debate used).
 */
export async function recordCall(m: Market, consensus: ConsensusResult, model: string, run: RunInfo = {}): Promise<void> {
  const revised = new Map(consensus.weights.map((w) => [w.agent, w.prob]));
  const agents: Record<string, unknown> = Object.fromEntries(
    Object.entries(m.takes ?? {}).map(([id, t]) => [
      id,
      {
        opening: t.prob, revised: revised.get(id as AgentId) ?? null, headline: t.headline, body: t.body, evidence: t.evidence, challenge: t.challenge,
        // v3: what the agent asked for in round 3 (before the cap) and why.
        ...(t.revision ? { asked: t.revision.prob, revision: t.revision.text, movedBy: t.revision.movedBy } : {}),
      },
    ]),
  );
  // Scout's number depends on the viewer's followed sources, so only the number is kept,
  // and the committee is logged without Scout so every viewer's call is the same forecast.
  if (revised.has("scout")) agents.scout = { revised: revised.get("scout")! };
  await database()`
    INSERT INTO calibration_calls (market_id, platform, question, called_at, committee, crowd, model, confidence, agents, method, committee_alone,
                                   user_id, official, script)
    VALUES (${m.id}, ${m.platform}, ${m.question}, ${new Date().toISOString()}, ${consensus.withoutSourcesProb ?? consensus.prob}, ${m.marketProb},
            ${model}, ${consensus.confidence}, ${JSON.stringify(agents)}::jsonb, ${METHOD_VERSION}, ${consensus.committeeProb ?? null},
            ${run.userId ?? null}, ${run.official ?? false}, ${run.script ? JSON.stringify(run.script) : null}::jsonb)
  `;
}

/**
 * The official calls only. Anyone can run a debate, so if visitors' runs counted, whoever debated a market
 * first would set its scored call, and the record could be gamed or cherry-picked.
 */
async function readCalls(): Promise<Call[]> {
  const rows = await database()`
    SELECT market_id AS id, platform, question, called_at AS at, committee, crowd, agents, method, committee_alone
    FROM calibration_calls
    WHERE official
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
    method: row.method ? String(row.method) : "v1-linear",
    committeeAlone: row.committee_alone == null ? undefined : Number(row.committee_alone),
  }));
}

export { brier };

/**
 * Keeps each market's earliest call. A market debated five times would otherwise count five times,
 * and later calls have seen more of the answer. Expects calls sorted oldest first.
 */
export function firstCallPerMarket(calls: Call[]): Call[] {
  const seen = new Set<string>();
  return calls.filter((c) => !seen.has(c.id) && seen.add(c.id));
}

/** Runs `fn` over `items` with at most `limit` in flight: dozens of parallel calls get rate-limited by the platforms. */
async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

export async function calibrationReport(): Promise<CalibrationReport> {
  const all = await readCalls();
  const calls = firstCallPerMarket(all);
  const ids = [...new Set(calls.map((c) => c.id))];
  const outcomes = new Map(await mapLimit(ids, 6, async (id) => [id, await resolution(id)] as const));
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
    crowd: learnCrowdWeight(resolved),
    byMethod: [...new Set(calls.map((c) => c.method ?? "v1-linear"))].sort().map((method) => {
      const mine = resolved.filter((c) => (c.method ?? "v1-linear") === method);
      return {
        method,
        resolved: mine.length,
        committeeBrier: brier(mine.map((c) => ({ p: c.committee, o: c.outcome }))),
        crowdBrier: brier(mine.map((c) => ({ p: c.crowd, o: c.outcome }))),
      };
    }),
    record: trackRecord(calls, resolved),
  };
}

/**
 * The crowd's weight in the final call: inverse-Brier of the specialists' own pooled call against the crowd's
 * price on resolved markets, shrunk toward CROWD_PRIOR as if the prior were worth PRIOR_STRENGTH markets.
 */
export function learnCrowdWeight(resolved: ScoredCall[]): CrowdWeight {
  const n = resolved.length;
  if (!n) return { n, prior: CROWD_PRIOR, fromRecord: null, used: CROWD_PRIOR };
  const scores = {
    committee: brier(resolved.map((c) => ({ p: c.committeeAlone ?? c.committee, o: c.outcome })))!,
    crowd: brier(resolved.map((c) => ({ p: c.crowd, o: c.outcome })))!,
  };
  const prior = { committee: 1 - CROWD_PRIOR, crowd: CROWD_PRIOR };
  const fromRecord = shrunkInverseBrier(scores, prior, n, 0).crowd;
  return { n, prior: CROWD_PRIOR, fromRecord, used: shrunkInverseBrier(scores, prior, n, PRIOR_STRENGTH).crowd };
}

/** The committee's habits across logged markets: which way it leans against the crowd, and what that has cost. */
export function trackRecord(calls: Call[], resolved: ScoredCall[]): TrackRecord {
  const alone = (c: Call) => c.committeeAlone ?? c.committee;
  const edges = calls.map((c) => alone(c) - c.crowd);
  return {
    markets: calls.length,
    resolved: resolved.length,
    meanEdge: edges.length ? Math.round((edges.reduce((a, b) => a + b, 0) / edges.length) * 100) : null,
    shareBelowCrowd: edges.length ? edges.filter((e) => e < 0).length / edges.length : null,
    committeeBrier: brier(resolved.map((c) => ({ p: alone(c), o: c.outcome }))),
    crowdBrier: brier(resolved.map((c) => ({ p: c.crowd, o: c.outcome }))),
    missedYes: resolved.filter((c) => c.outcome === 1 && alone(c) < c.crowd).length,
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

export interface DebateCalibration {
  weights: Record<string, number>;
  crowdWeight: number;
  record: TrackRecord | null;
  /** How the current method (METHOD_VERSION) has scored, which decides how strongly a disagreement is worded. */
  current: MethodRecord;
}

/** The current method's record. It "beats the crowd" only with enough resolved markets to mean something. */
export interface MethodRecord {
  method: string;
  resolved: number;
  committeeBrier: number | null;
  crowdBrier: number | null;
  beatsCrowd: boolean;
}


function methodRecord(byMethod: CalibrationReport["byMethod"] = []): MethodRecord {
  const m = byMethod.find((x) => x.method === METHOD_VERSION);
  const resolved = m?.resolved ?? 0;
  const committeeBrier = m?.committeeBrier ?? null;
  const crowdBrier = m?.crowdBrier ?? null;
  return {
    method: METHOD_VERSION,
    resolved,
    committeeBrier,
    crowdBrier,
    beatsCrowd: resolved >= PROVEN_AFTER && committeeBrier !== null && crowdBrier !== null && committeeBrier < crowdBrier,
  };
}

const priorCalibration = (): DebateCalibration => ({
  weights: Object.fromEntries(CORE.map((id) => [id, AGENTS[id as AgentId].weight])),
  crowdWeight: CROWD_PRIOR,
  record: null,
  current: methodRecord(),
});

let cached: { at: number; value: Promise<DebateCalibration> } | null = null;

/** What live debates learn from the record, recomputed at most hourly. Falls back to the priors if anything fails. */
export function currentCalibration(): Promise<DebateCalibration> {
  if (!sql) return Promise.resolve(priorCalibration());
  if (!cached || Date.now() - cached.at > 3600e3) {
    const value = calibrationReport()
      .then((r) => ({ weights: r.weights.used, crowdWeight: r.crowd.used, record: r.record, current: methodRecord(r.byMethod) }))
      .catch((err) => {
        console.error("[calibration] learning from the record failed, using priors:", err);
        cached = null;
        return priorCalibration();
      });
    cached = { at: Date.now(), value };
  }
  return cached.value;
}

/** The learned agent weights alone (kept for callers that only need those). */
export const currentWeights = () => currentCalibration().then((c) => c.weights);
