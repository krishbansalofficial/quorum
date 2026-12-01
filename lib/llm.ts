import { AGENTS, CORE_AGENTS } from "./agents";
import { parseJson } from "./json";
import { withLiveContext } from "./providers";
import type { TrackRecord } from "./calibration";
import type { AgentId, AgentTake, Market, SourcePost } from "./types";

/**
 * LLM provider layer.
 *
 * LLM_PROVIDER=mock (default): the scripted takes in lib/markets.ts are used.
 * LLM_PROVIDER=anthropic: each specialist writes its own opening read; in a second pass, after
 * seeing everyone's openings, picks a colleague to challenge; and in a third, after the whole
 * cross-examination, revises its own number (capped by the engine). Weighting stays in lib/engine.ts.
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
    "You are deliberately not shown the crowd's price: do not guess or mention what the market says. Pick your reference class by structural strength, not by current form: how often have cases with comparable resources, size, institutional power and long-run record had this outcome over many years? (For a club, that's clubs of similar wealth and pedigree, not 'teams in the bottom three after 13 games'.) Treat recent results, slumps, streaks and alarming coverage as short-run noise that mostly reverts; your colleagues cover momentum and news. Move away from the structural base rate only for a structural change: a points deduction, an ownership or funding collapse, a rule change, a lasting loss of resources. One of your evidence items must be \"Base rate: N%\", for your structural reference class.",
  rhea: "Use the committee's track record below. If it has leaned one way against the crowd and been wrong, correct for that bias. Without a specific reason to differ, stay close to the crowd.",
};

/**
 * Specialists who never see the crowd's price. Barbara's outside view is only worth having if it's formed
 * without the market's number: otherwise every specialist anchors on it and the committee just echoes the crowd.
 * (Colleagues may mention the price in later rounds; her opening is the independent read.)
 */
const PRICE_BLIND: CoreId[] = ["atlas"];

/** What every specialist knows, then the briefing only this one reads (built in lib/providers.ts). */
const marketContext = (m: Market, id: CoreId) =>
  [
    `Today's date: ${today()}. Your training data is older than this, so trust the evidence below over what you remember.`,
    `Market: ${m.question}`,
    `What resolves it: ${m.description.length > 400 ? `${m.description.slice(0, 400)}…` : m.description}`,
    ...(PRICE_BLIND.includes(id) ? [] : [`Crowd price for YES: ${Math.round(m.marketProb * 100)}%`]),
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
  const out = parseJson<Opening>(await callClaude(system, user));
  const prob = Number(out.prob);
  if (!Number.isFinite(prob)) throw new Error(`${a.name} replied without a usable probability`);
  // The UI calls .map on evidence, so a non-array reply must not reach it.
  const evidence = Array.isArray(out.evidence) ? out.evidence.map((e) => String(e)).slice(0, 3) : [];
  // The UI renders these as text, so never pass a non-string through.
  return { headline: String(out.headline ?? ""), body: String(out.body ?? ""), prob: Math.min(0.99, Math.max(0.01, prob)), evidence };
}

async function challenge(m: Market, id: CoreId, openings: Record<CoreId, Opening>) {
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

type Opening = Omit<AgentTake, "challenge" | "revision">;

/** Extra round-3 guidance for agents whose job is to resist a particular kind of pressure. */
const HOLD: Partial<Record<CoreId, string>> = {
  atlas:
    "Your role is the structural view, so recent form, price moves and how worried the coverage sounds are not reasons for you to move: that is your colleagues' evidence, and it already counts through them. Move only if a colleague shows the structure itself has changed, or that your reference class is the wrong one for cases this strong.",
};

/**
 * Round 3: the agent reads every opening and the whole cross-examination, then revises in its own words.
 * It should move for evidence it lacked or a real flaw exposed, not for confidence, numbers or the crowd.
 * The engine caps how far it may move (lib/forecast.ts boundedRevision).
 */
async function revise(m: Market, id: CoreId, openings: Record<CoreId, Opening>, challenges: Record<CoreId, { to: AgentId; text: string }>) {
  const a = AGENTS[id];
  const name = (o: CoreId) => `${AGENTS[o].name} (${AGENTS[o].role})`;
  const ids = CORE_AGENTS as CoreId[];
  const reads = ids.filter((o) => o !== id).map((o) => `- ${name(o)}, ${Math.round(openings[o].prob * 100)}%: ${openings[o].body}`).join("\n");
  const atMe = ids.filter((o) => challenges[o].to === id).map((o) => `- ${name(o)}: ${challenges[o].text}`);
  const elsewhere = ids.filter((o) => challenges[o].to !== id).map((o) => `- ${name(o)} to ${AGENTS[challenges[o].to].name}: ${challenges[o].text}`);
  const system = `You are ${a.name}, the ${a.role}, in the last round of a prediction-market debate. ${a.brief} Revise your probability after hearing your colleagues. Move only for an argument that brings evidence you lacked or exposes a real flaw in your reasoning: if your read rested on something you said you couldn't see, and a colleague's evidence supplies it, update. Do not move because colleagues sound confident, because several agree, or because they repeat the crowd's price. Holding firm is fine when your evidence still stands; say why.${HOLD[id] ? ` ${HOLD[id]}` : ""} Plain English for casual readers, one or two sentences, name the colleague whose argument moved you (or say why none did). Do not state your new number in the text; it is shown separately. Reply with exactly one valid JSON object, with double-quoted keys and strings, no markdown, no code fences, and no text before or after it.`;
  const user = [
    marketContext(m, id),
    "",
    `Your opening read, ${Math.round(openings[id].prob * 100)}%: ${openings[id].body}`,
    "",
    "Your colleagues' openings:",
    reads,
    "",
    atMe.length ? `Challenges to you:\n${atMe.join("\n")}` : "Nobody challenged you directly.",
    "",
    `The rest of the cross-examination:\n${elsewhere.join("\n")}`,
    "",
    `JSON: {"prob": number between 0 and 1, "text": string, "movedBy": one of ${JSON.stringify(ids.filter((o) => o !== id))} or null}`,
  ].join("\n");
  const out = parseJson<{ prob: number; text: string; movedBy: string | null }>(await callClaude(system, user));
  const prob = Number(out.prob);
  if (!Number.isFinite(prob)) throw new Error(`${a.name} revised without a usable probability`);
  const movedBy = ids.includes(out.movedBy as CoreId) && out.movedBy !== id ? (out.movedBy as AgentId) : null;
  return { prob: Math.min(0.99, Math.max(0.01, prob)), text: String(out.text ?? ""), movedBy };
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
    const openings = Object.fromEntries(ids.map((id, i) => [id, ops[i]])) as Record<CoreId, Opening>;
    const chs = await Promise.all(ids.map((id) => challenge(live, id, openings)));
    const challenges = Object.fromEntries(ids.map((id, i) => [id, chs[i]])) as Record<CoreId, { to: AgentId; text: string }>;
    const revs = await Promise.all(ids.map((id) => revise(live, id, openings, challenges)));
    const takes = Object.fromEntries(
      ids.map((id, i) => [id, { ...openings[id], prob: Math.min(0.99, Math.max(0.01, Number(openings[id].prob))), challenge: chs[i], revision: revs[i] }]),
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
