// Shared types for markets, agents, debates and followed sources.

export type Category = "Politics" | "Economy" | "World" | "Climate" | "Technology" | "Culture";

export type AgentId = "quinn" | "mara" | "atlas" | "rhea" | "scout";

export interface Agent {
  id: AgentId;
  name: string;
  role: string;
  initials: string;
  color: string;
  /** What this agent is fed (shown as a tag). */
  data: string;
  /** The method it applies (shown as a tag). Only claims the code actually makes. */
  method: string;
  /** Base weight in the consensus before normalisation. */
  weight: number;
  brief: string;
  proOnly?: boolean;
}

/** One specialist's scripted read on a market (used by the mock engine). */
export interface AgentTake {
  prob: number; // 0..1
  headline: string;
  body: string;
  evidence: string[];
  /** The challenge this agent raises against another agent in round 2. */
  challenge: { to: AgentId; text: string };
  /**
   * Round 3 on live markets: the agent's own revision after reading every opening and challenge.
   * `prob` is what it asked for; the engine caps the move (lib/forecast.ts boundedRevision).
   * Missing on practice markets, which revise by the fixed rule instead.
   */
  revision?: { prob: number; text: string; movedBy: AgentId | null };
}

export interface Market {
  id: string;
  question: string;
  description: string;
  category: Category;
  platform: "Polymarket" | "Kalshi";
  marketProb: number; // crowd price for YES, 0..1
  change24h: number; // points
  changeLabel?: string; // what change24h covers; defaults to "Since yesterday"
  volume: string;
  traders?: number; // not provided by live feeds
  resolves: string; // human date
  /** Live markets have crowd prices only, so `consensus` is optional. */
  history: { label: string; market: number; consensus?: number }[];
  signals: { label: string; value: string; note: string; tone: "up" | "down" | "neutral" }[];
  summary: string;
  /** Demo markets: scripted takes. Live markets: undefined until the LLM writes them. */
  takes?: Record<Exclude<AgentId, "scout">, AgentTake>;
  keywords: string[];
  /** True for markets pulled from a live feed. */
  live?: boolean;
  /** Polymarket YES token id, used for the order book and price history. */
  tokenId?: string;
  /** Kalshi market and series tickers, used for the order book and price history. */
  ticker?: string;
  series?: string;
  /** Fine print beyond `description` (Kalshi's secondary rules). Read by the agents, not shown in the UI. */
  extraRules?: string;
  /** The market's page on its platform (live markets). */
  url?: string;
  /** What it costs to buy each side right now (market page only; lib/providers.ts tradeQuote). */
  quote?: Quote;
  /** Close time (ISO) of a live market, for horizons such as the implied hazard rate. */
  closes?: string;
  /**
   * Live markets: each specialist's own briefing, computed from live data before the debate
   * (lib/providers.ts withLiveContext; Glenn's track record is added in lib/llm.ts). Each reads only theirs.
   */
  briefs?: Partial<Record<Exclude<AgentId, "scout">, string>>;
}

export type SourcePlatform = "reddit" | "substack" | "bluesky";

export interface FollowedSource {
  id: string; // e.g. "substack:natesilver.net", "bluesky:apnews.com" or "reddit:r/Economics"
  platform: SourcePlatform;
  handle: string; // "natesilver.net", "apnews.com" or "r/Economics"
}

export interface SourcePost {
  sourceId: string;
  author: string;
  text: string;
  stance: "yes" | "no" | "neutral";
  marketIds: string[];
  ago: string;
  engagement: string;
}

// ---- Debate stream events (server -> client, newline-delimited SSE) ----

export type Round = 1 | 2 | 3;

export interface DebateMessage {
  id: string;
  agent: AgentId;
  round: Round;
  kind: "opening" | "challenge" | "revision";
  replyTo?: AgentId;
  headline?: string;
  text: string;
  prob?: number;
  previousProb?: number;
  evidence?: string[];
  citedPosts?: SourcePost[];
}

export interface ConsensusResult {
  prob: number;
  confidence: number;
  leaning: string;
  edge: number; // consensus - market, in points
  spread: number; // max-min agent prob, in points
  weights: { agent: AgentId; weight: number; prob: number }[];
  summary: string;
  withoutSourcesProb?: number;
  /** The four specialists pooled on their own, before the crowd anchor (live debates). */
  committeeProb?: number;
  /** The weight the crowd's price got in the final call, learned from the track record. */
  crowdWeight?: number;
}

export type DebateEvent =
  | { type: "round"; round: Round; title: string; subtitle: string }
  | { type: "message_start"; message: Omit<DebateMessage, "text"> }
  | { type: "delta"; id: string; text: string }
  | { type: "message_end"; id: string }
  | { type: "consensus"; result: ConsensusResult }
  | { type: "done" }
  | { type: "error"; message: string };

/** A live market's order book as a buyer sees it. Each contract pays $1 if its side wins. */
export interface Quote {
  /** Contracts on offer for each side, cheapest first: price per contract and how many. */
  yes: { price: number; size: number }[];
  no: { price: number; size: number }[];
  /** Best YES ask minus best YES bid, in dollars. */
  spread: number;
  /** Dollars of orders resting within 5¢ of the midpoint, on both sides. */
  depthNearPrice: number;
  /** Which fee model to estimate with (lib/forecast.ts tradeFee). */
  fees: "kalshi" | "none";
}
