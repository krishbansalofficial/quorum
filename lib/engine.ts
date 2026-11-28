import { AGENTS, CORE_AGENTS } from "./agents";
import { postsForMarket } from "./sources";
import type {
  AgentId,
  ConsensusResult,
  DebateEvent,
  DebateMessage,
  FollowedSource,
  Market,
  Round,
  SourcePost,
} from "./types";

/**
 * The debate engine.
 *
 * A debate has three rounds, modelled on an investment committee:
 *   1. Opening reads   — every specialist states an independent probability + evidence.
 *   2. Cross-exam      — each specialist challenges one other specialist's weakest point.
 *   3. Revised calls   — challenged specialists update (or defend) their number.
 * The final forecast is a weighted average of revised calls; confidence falls as
 * the agents disagree more.
 *
 * In mock mode the arguments come from the scripted takes in lib/markets.ts.
 * The structure (rounds, challenges, weighting) is the real framework — swapping
 * in an LLM only changes who writes the text (see lib/llm.ts).
 */

export interface DebateOptions {
  follows?: FollowedSource[];
  /** Pro tier: include the Scout agent that argues from followed sources. */
  pro?: boolean;
  /** Posts already fetched for this live market (newsletters, Bluesky, Reddit). Defaults to the demo sample posts. */
  posts?: SourcePost[];
  /** Core-agent weights learned from the track record (lib/calibration.ts). Defaults to the priors in lib/agents.ts. */
  weights?: Partial<Record<AgentId, number>>;
}

export interface DebateScript {
  rounds: { round: Round; title: string; subtitle: string; messages: DebateMessage[] }[];
  consensus: ConsensusResult;
}

const pct = (p: number) => `${Math.round(p * 100)}%`;
const lean = (p: number) => (p >= 0.6 ? "leaning yes" : p <= 0.4 ? "leaning no" : "a close call");
export const leaningLabel = (p: number) => (p >= 0.6 ? "Leaning yes" : p <= 0.4 ? "Leaning no" : "Close call");
const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));
const round2 = (x: number) => Math.round(x * 100) / 100;

function scoutRead(market: Market, posts: SourcePost[]) {
  const yes = posts.filter((p) => p.stance === "yes").length;
  const no = posts.filter((p) => p.stance === "no").length;
  const tilt = (yes - no) / Math.max(posts.length, 1);
  const prob = round2(clamp(market.marketProb + tilt * 0.18, 0.03, 0.97));
  return { prob, yes, no };
}

export function buildDebate(market: Market, opts: DebateOptions = {}): DebateScript {
  const takes = market.takes;
  if (!takes) throw new Error("This market has no agent takes yet");
  const follows = opts.follows ?? [];
  const posts = opts.pro ? (opts.posts ?? postsForMarket(market)) : [];
  const scoutActive = opts.pro && posts.length > 0;

  // ---------- Round 1: opening reads ----------
  const opening: DebateMessage[] = CORE_AGENTS.map((id) => {
    const t = takes[id as Exclude<AgentId, "scout">];
    return {
      id: `r1-${id}`,
      agent: id,
      round: 1,
      kind: "opening",
      headline: t.headline,
      text: t.body,
      prob: t.prob,
      evidence: t.evidence,
    };
  });

  const probs: Partial<Record<AgentId, number>> = {};
  for (const m of opening) probs[m.agent] = m.prob!;

  if (opts.pro) {
    if (scoutActive) {
      const s = scoutRead(market, posts);
      probs.scout = s.prob;
      const sourcesNamed = Array.from(new Set(posts.map((p) => p.sourceId.split(":")[1]))).join(", ");
      opening.push({
        id: "r1-scout",
        agent: "scout",
        round: 1,
        kind: "opening",
        headline:
          s.yes > s.no ? "Your sources lean yes" : s.no > s.yes ? "Your sources lean no" : "Your sources are split",
        text: `I read ${posts.length} recent post${posts.length > 1 ? "s" : ""} from the sources you follow (${sourcesNamed}) that discuss this market. ${s.yes} lean yes, ${s.no} lean no. Weighting them against the crowd price gives me ${pct(s.prob)}.`,
        prob: s.prob,
        evidence: [`${posts.length} relevant posts`, `${s.yes} yes · ${s.no} no`, "Weighted lightly (15%)"],
        citedPosts: posts,
      });
    } else {
      opening.push({
        id: "r1-scout",
        agent: "scout",
        round: 1,
        kind: "opening",
        headline: "Nothing from your sources yet",
        text:
          follows.length === 0
            ? "You aren't following any sources yet. Add a newsletter or Bluesky account on the Following page and I'll bring their view into the debate."
            : "None of the sources you follow have posted about this market recently, so I'm sitting this one out. My weight is redistributed to the other specialists.",
      });
    }
  }

  // ---------- Round 2: cross-examination ----------
  const challenged = new Map<AgentId, AgentId>(); // target -> challenger
  const cross: DebateMessage[] = CORE_AGENTS.map((id) => {
    const c = takes[id as Exclude<AgentId, "scout">].challenge;
    if (!challenged.has(c.to)) challenged.set(c.to, id);
    return { id: `r2-${id}`, agent: id, round: 2, kind: "challenge", replyTo: c.to, text: c.text };
  });

  if (scoutActive) {
    // Scout challenges the specialist who disagrees most with the user's sources.
    const sp = probs.scout!;
    const target = CORE_AGENTS.reduce((a, b) => (Math.abs(probs[b]! - sp) > Math.abs(probs[a]! - sp) ? b : a));
    const strongest = [...posts].sort((a, b) => (a.stance === "neutral" ? 1 : 0) - (b.stance === "neutral" ? 1 : 0))[0];
    challenged.set(target, "scout");
    cross.push({
      id: "r2-scout",
      agent: "scout",
      round: 2,
      kind: "challenge",
      replyTo: target,
      text: `${AGENTS[target].name}, you're furthest from what your followed sources are saying. ${strongest.author} (${strongest.sourceId.split(":")[1]}) argues: "${strongest.text}" Does that change your read?`,
      citedPosts: [strongest],
    });
  }

  // ---------- Round 3: revised calls ----------
  const participating = Object.keys(probs) as AgentId[];
  const mean = participating.reduce((s, a) => s + probs[a]!, 0) / participating.length;
  const revised: Partial<Record<AgentId, number>> = { ...probs };

  const revisions: DebateMessage[] = participating.filter((id) => id !== "scout").map((id) => {
    const before = probs[id]!;
    const challenger = challenged.get(id);
    let after = before;
    let text: string;
    if (challenger) {
      const pull = challenger === "scout" ? 0.3 : 0.4;
      after = round2(before + (mean - before) * pull);
      const delta = Math.round((after - before) * 100);
      if (Math.abs(delta) < 1) {
        text = `${AGENTS[challenger].name}'s challenge doesn't change my evidence. Holding at ${pct(before)}.`;
      } else {
        const why = delta < 0 ? "I was leaning too hard on the bullish case" : "I was discounting the upside too much";
        text = `${AGENTS[challenger].name} has a fair point — ${why}. I'm moving from ${pct(before)} to ${pct(after)}, still ${lean(after)}.`;
      }
    } else {
      text = `Nobody landed a clean hit on my evidence this round. Holding at ${pct(before)}.`;
    }
    revised[id] = after;
    return { id: `r3-${id}`, agent: id, round: 3, kind: "revision", text, prob: after, previousProb: before };
  });

  const consensus = aggregate(market, revised, scoutActive ? { ...revised, scout: undefined } : undefined, opts.weights);

  return {
    rounds: [
      { round: 1, title: "Opening reads", subtitle: "Each specialist states an independent call", messages: opening },
      { round: 2, title: "Cross-examination", subtitle: "Every specialist challenges another's weakest point", messages: cross },
      { round: 3, title: "Revised calls", subtitle: "Specialists update — or defend — their numbers", messages: revisions },
    ],
    consensus,
  };
}

function weighted(probs: Partial<Record<AgentId, number>>, learned: Partial<Record<AgentId, number>> = {}) {
  const ids = (Object.keys(probs) as AgentId[]).filter((a) => probs[a] !== undefined);
  const w = (a: AgentId) => learned[a] ?? AGENTS[a].weight;
  const total = ids.reduce((s, a) => s + w(a), 0);
  const weights = ids.map((a) => ({ agent: a, weight: w(a) / total, prob: probs[a]! }));
  const prob = weights.reduce((s, w) => s + w.weight * w.prob, 0);
  return { prob, weights };
}

/** A plain-English reading of a live call: where it sits against the crowd, and how much the agents agree. */
function describeCall(prob: number, crowd: number, spread: number): string {
  const edge = Math.round((prob - crowd) * 100);
  const vsCrowd =
    Math.abs(edge) < 2
      ? `The committee lands where the crowd is, at ${Math.round(prob * 100)}%.`
      : `The committee is ${Math.abs(edge)} point${Math.abs(edge) === 1 ? "" : "s"} ${edge > 0 ? "more" : "less"} confident than the crowd that this happens.`;
  const agreement =
    spread <= 10
      ? `Its specialists ended within ${spread} points of each other, so treat this as a fairly firm read.`
      : spread <= 25
        ? `Its specialists ended ${spread} points apart, so there is real disagreement behind the number.`
        : `Its specialists ended ${spread} points apart: read the debate before trusting the average.`;
  return `${vsCrowd} ${agreement}`;
}

function aggregate(
  market: Market,
  probs: Partial<Record<AgentId, number>>,
  withoutSources?: Partial<Record<AgentId, number>>,
  learned?: Partial<Record<AgentId, number>>,
): ConsensusResult {
  const { prob, weights } = weighted(probs, learned);
  const ps = weights.map((w) => w.prob);
  const m = ps.reduce((s, p) => s + p, 0) / ps.length;
  const sd = Math.sqrt(ps.reduce((s, p) => s + (p - m) ** 2, 0) / ps.length);
  const confidence = clamp(0.95 - sd * 3.2, 0.45, 0.93);
  const result: ConsensusResult = {
    prob: round2(prob),
    confidence: round2(confidence),
    leaning: leaningLabel(prob),
    edge: Math.round((prob - market.marketProb) * 100),
    spread: Math.round((Math.max(...ps) - Math.min(...ps)) * 100),
    weights,
    // Live markets have no scripted summary, so say what the numbers mean.
    summary: market.live ? describeCall(prob, market.marketProb, Math.round((Math.max(...ps) - Math.min(...ps)) * 100)) : market.summary,
  };
  if (withoutSources) {
    const base = weighted(withoutSources, learned).prob;
    result.withoutSourcesProb = round2(base);
    const diff = Math.round((prob - base) * 100);
    if (diff !== 0) {
      result.summary += ` Your followed sources nudged the call ${diff > 0 ? "up" : "down"} ${Math.abs(diff)} pt${Math.abs(diff) > 1 ? "s" : ""}.`;
    } else {
      result.summary += " Your followed sources agreed with the committee, so the call didn't move.";
    }
  }
  return result;
}

/** Baseline consensus (free tier, no followed sources) used on cards. Null until a live market has takes. */
export function baselineConsensus(market: Market): ConsensusResult | null {
  return market.takes ? buildDebate(market).consensus : null;
}

/** Flatten a script into the stream of events sent to the browser. */
export function* scriptToEvents(script: DebateScript): Generator<DebateEvent> {
  for (const r of script.rounds) {
    yield { type: "round", round: r.round, title: r.title, subtitle: r.subtitle };
    for (const msg of r.messages) {
      const { text, ...meta } = msg;
      yield { type: "message_start", message: meta };
      // Stream word by word so it reads like a live debate.
      const words = text.split(/(\s+)/);
      for (let i = 0; i < words.length; i += 3) {
        yield { type: "delta", id: msg.id, text: words.slice(i, i + 3).join("") };
      }
      yield { type: "message_end", id: msg.id };
    }
  }
  yield { type: "consensus", result: script.consensus };
  yield { type: "done" };
}
