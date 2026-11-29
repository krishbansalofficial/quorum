import { AGENTS, CORE_AGENTS } from "./agents";
import { parseJson } from "./json";
import { withLiveContext } from "./providers";
import type { TrackRecord } from "./calibration";
import type { AgentId, AgentTake, Market, SourcePost } from "./types";

/**
 * LLM provider layer.
 *
 * LLM_PROVIDER=mock (default): the scripted takes in lib/markets.ts are used.
 * LLM_PROVIDER=anthropic: each specialist writes its own opening read, then
 * (in a second pass, after seeing everyone's openings) picks a colleague to
 * challenge. The debate engine's rounds, revision rule and weighting stay the same.
 *
 * Demo markets never call the LLM: they always use their scripted takes, so a demo never breaks.
 * Live markets have no scripted takes, so they report any error instead.
 */

export const provider = (process.env.LLM_PROVIDER ?? "mock").toLowerCase();
export const model = process.env.ANTHROPIC_MODEL ?? "claude-haiku-5-5";

type CoreId = Exclude<AgentId, "scout">;

async function callClaude(system: string, user: string): Promise<string> {
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) throw new Error("ANTHROPIC_API_KEY is not set");
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-api-key": key,
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify({
      model,
      // Thinking is on by default for current models and counts toward max_tokens,
      // so leave room for it on top of the short JSON reply.
      max_tokens: 4000,
      // Set explicitly: the default differs by model (medium on Haiku/Opus, high on Sonnet).
      output_config: { effort: "medium" },
      system,
      messages: [{ role: "user", content: user }],
    }),
    signal: AbortSignal.timeout(30000), // a hung call would otherwise stall the debate stream
  });
  if (!res.ok) throw new Error(`Anthropic API ${res.status}: ${await res.text()}`);
  const data = (await res.json()) as { content: { type: string; text?: string }[]; stop_reason?: string };
  if (data.stop_reason === "max_tokens") throw new Error("Claude's reply was cut off (max_tokens)");
  if (data.stop_reason === "refusal") throw new Error("Claude declined to answer");
  return data.content.map((c) => (c.type === "text" ? (c.text ?? "") : "")).join("");
}

// Models assume it's still their training cutoff unless told the date.
const today = () => new Date().toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric" });

/** Each specialist's job, on top of its role description in lib/agents.ts. */
const TASK: Record<CoreId, string> = {
  quinn: "Start from the crowd's price. Move away from it only for a quantitative reason in your briefing, and say which one.",
  mara: "Weigh each headline by its recency weight. Say whether anything genuinely new has happened that the price may not reflect yet; repeated coverage of old news is not new information.",
  atlas:
    "First name a reference class of similar past situations and estimate its base rate. Then adjust for this case's specifics and the exact resolution rules. One of your evidence items must be \"Base rate: N%\".",
  rhea: "Use the committee's track record below. If it has leaned one way against the crowd and been wrong, correct for that bias. Without a specific reason to differ, stay close to the crowd.",
};

/** What every specialist knows, then the briefing only this one reads (built in lib/providers.ts). */
const marketContext = (m: Market, id: CoreId) =>
  [
    `Today's date: ${today()}. Your training data is older than this, so trust the evidence below over what you remember.`,
    `Market: ${m.question}`,
    `What resolves it: ${m.description.length > 400 ? `${m.description.slice(0, 400)}…` : m.description}`,
    `Crowd price for YES: ${Math.round(m.marketProb * 100)}%`,
    "",
    `Your briefing (the other specialists have their own):`,
    m.briefs?.[id] ?? "No briefing could be built; reason from the question and the price.",
  ].join("\n");

/** Glenn's briefing: the committee's habits and scores so far (lib/calibration.ts trackRecord). */
function recordBrief(r: TrackRecord | null): string {
  if (!r || r.markets === 0) return "Track record: nothing has been logged yet, so there is no evidence of a bias either way.";
  const lines = [
    `Track record: the committee has called ${r.markets} live markets.`,
    r.meanEdge !== null && r.shareBelowCrowd !== null
      ? `On average it sat ${Math.abs(r.meanEdge)} points ${r.meanEdge < 0 ? "below" : "above"} the crowd, and below the crowd on ${Math.round(r.shareBelowCrowd * 100)}% of markets.`
      : "",
    r.resolved > 0 && r.committeeBrier !== null && r.crowdBrier !== null
      ? `On the ${r.resolved} that have resolved, its Brier score is ${r.committeeBrier.toFixed(3)} against the crowd's ${r.crowdBrier.toFixed(3)} (lower is better; always saying 50% scores 0.250). It was below the crowd on ${r.missedYes} market${r.missedYes === 1 ? "" : "s"} that then resolved YES.`
      : "None has resolved yet.",
  ];
  return lines.filter(Boolean).join("\n");
}

async function opening(m: Market, id: CoreId) {
  const a = AGENTS[id];
  const system = `You are ${a.name}, the ${a.role} on a prediction-market analysis committee. ${a.brief} ${TASK[id]} Write for casual readers with no finance background: plain English, no jargon, at most 3 sentences. Reply with exactly one valid JSON object, with double-quoted keys and strings, no markdown, no code fences, and no text before or after it.`;
  const user = `${marketContext(m, id)}\n\nGive your independent read. JSON shape: {"headline": string (max 8 words), "body": string, "prob": number between 0 and 1, "evidence": [3 short strings, max 5 words each]}`;
  const out = parseJson<Omit<AgentTake, "challenge">>(await callClaude(system, user));
  const prob = Number(out.prob);
  if (!Number.isFinite(prob)) throw new Error(`${a.name} replied without a usable probability`);
  // The UI calls .map on evidence, so a non-array reply must not reach it.
  const evidence = Array.isArray(out.evidence) ? out.evidence.map((e) => String(e)).slice(0, 3) : [];
  // The UI renders these as text, so never pass a non-string through.
  return { headline: String(out.headline ?? ""), body: String(out.body ?? ""), prob: Math.min(0.99, Math.max(0.01, prob)), evidence };
}

async function challenge(m: Market, id: CoreId, openings: Record<CoreId, Omit<AgentTake, "challenge">>) {
  const a = AGENTS[id];
  const others = CORE_AGENTS.filter((o) => o !== id)
    .map((o) => `${o} (${AGENTS[o].name}, ${AGENTS[o].role}) said ${Math.round(openings[o as CoreId].prob * 100)}%: ${openings[o as CoreId].body}`)
    .join("\n");
  const system = `You are ${a.name}, the ${a.role}. You are cross-examining colleagues. Be pointed but fair, one or two sentences, address them by name. Reply with exactly one valid JSON object, with double-quoted keys and strings, no markdown, no code fences, and no text before or after it.`;
  const user = `${marketContext(m, id)}\n\nYour read: ${openings[id].body}\n\nColleagues:\n${others}\n\nPick the colleague whose argument is weakest and challenge it. JSON: {"to": one of ${JSON.stringify(CORE_AGENTS.filter((o) => o !== id))}, "text": string}`;
  const out = parseJson<{ to: AgentId; text: string }>(await callClaude(system, user));
  if (!CORE_AGENTS.includes(out.to) || out.to === id) throw new Error(`${a.name} challenged an invalid colleague: ${out.to}`);
  return { to: out.to, text: String(out.text ?? "") };
}

/** Returns a copy of the market whose agent takes were written by the LLM, each from its own briefing. */
export async function withLiveTakes(m: Market, record: TrackRecord | null = null): Promise<Market> {
  // Demo markets always debate on their scripted takes: free, instant, and the fallback when the API is down.
  if (!m.live) return m;
  if (provider !== "anthropic") throw new Error("Live markets need LLM_PROVIDER=anthropic and an ANTHROPIC_API_KEY.");
  try {
    const withData = await withLiveContext(m);
    const live = { ...withData, briefs: { ...withData.briefs, rhea: [withData.briefs?.rhea, recordBrief(record)].filter(Boolean).join("\n") } };
    const ids = CORE_AGENTS as CoreId[];
    const ops = await Promise.all(ids.map((id) => opening(live, id)));
    const openings = Object.fromEntries(ids.map((id, i) => [id, ops[i]])) as Record<CoreId, Omit<AgentTake, "challenge">>;
    const chs = await Promise.all(ids.map((id) => challenge(live, id, openings)));
    const takes = Object.fromEntries(
      ids.map((id, i) => [id, { ...openings[id], prob: Math.min(0.99, Math.max(0.01, Number(openings[id].prob))), challenge: chs[i] }]),
    ) as Market["takes"];
    return { ...live, takes };
  } catch (err) {
    // Live markets have no scripted takes to fall back on, so the error is shown.
    throw new Error(`The committee could not run: ${err instanceof Error ? err.message.slice(0, 200) : "unknown error"}`);
  }
}

type Label = SourcePost["stance"] | "off-topic";

/**
 * Labels each real post yes/no/neutral for this market, and drops posts that only matched on keywords.
 * One call per debate, on the committee's model: telling indirect evidence from loosely related news
 * is a judgement call that Haiku gets wrong too often. On any failure the posts stay neutral, so Scout still runs.
 */
export async function labelStances(m: Market, posts: SourcePost[]): Promise<SourcePost[]> {
  if (provider !== "anthropic" || posts.length === 0) return posts;
  const system =
    "You label posts for a prediction-market committee. For each post, decide what it implies about the market resolving YES. Reply with exactly one valid JSON object, with double-quoted keys and strings, no markdown, no code fences, and no text before or after it.";
  const list = posts.map((p, i) => `${i}. ${p.author}: ${p.text}`).join("\n");
  const user = `Market: ${m.question}\nResolution: ${m.description}\n\nPosts:\n${list}\n\nFor each post, in order, give one label: "yes" if it gives evidence that makes YES more likely, "no" if it gives evidence that makes YES less likely, "neutral" if it bears on this outcome but doesn't lean, or "off-topic" if it doesn't bear on this outcome. Evidence can be indirect when the outcome depends on it: which party wins the House bears on who becomes Speaker. But a party's general fortunes say little about whether one particular long-shot person wins a nomination, so that is "off-topic". JSON: {"labels": [${posts.length} strings]}`;
  try {
    const out = parseJson<{ labels: Label[] }>(await callClaude(system, user));
    if (!Array.isArray(out.labels) || out.labels.length !== posts.length) throw new Error("label count mismatch");
    return posts.flatMap((p, i) => {
      const l = String(out.labels[i]).trim().toLowerCase();
      if (l === "off-topic") return [];
      return [{ ...p, stance: l === "yes" || l === "no" ? l : "neutral" }];
    });
  } catch (err) {
    console.error("[llm] stance labelling failed, keeping posts neutral:", err);
    return posts;
  }
}
