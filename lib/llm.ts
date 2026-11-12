import { AGENTS, CORE_AGENTS } from "./agents";
import { parseJson } from "./json";
import { withLiveContext } from "./providers";
import type { AgentId, AgentTake, Market, SourcePost } from "./types";

/**
 * LLM provider layer.
 *
 * LLM_PROVIDER=mock (default): the scripted takes in lib/markets.ts are used.
 * LLM_PROVIDER=anthropic: each specialist writes its own opening read, then
 * (in a second pass, after seeing everyone's openings) picks a colleague to
 * challenge. The debate engine's rounds, revision rule and weighting stay the same.
 *
 * Demo markets fall back to their scripted takes on any error, so a demo never breaks.
 * Live markets have no scripted takes, so they report the error instead.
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

const marketContext = (m: Market) =>
  `Today's date: ${today()}. Your training data is older than this, so trust the evidence below over what you remember.\nMarket: ${m.question}\nResolution: ${m.description}${m.extraRules ? `\nResolution details: ${m.extraRules}` : ""}\nCrowd price for YES: ${Math.round(m.marketProb * 100)}%\nResolves: ${m.resolves}\nSignals: ${m.signals.map((s) => `${s.label}: ${s.value} (${s.note})`).join("; ")}${m.liveContext ? `\n${m.liveContext}` : ""}`;

async function opening(m: Market, id: CoreId) {
  const a = AGENTS[id];
  const system = `You are ${a.name}, the ${a.role} on a prediction-market analysis committee. ${a.brief} Write for casual readers with no finance background: plain English, no jargon, at most 3 sentences. Reply with exactly one valid JSON object, with double-quoted keys and strings, no markdown, no code fences, and no text before or after it.`;
  const user = `${marketContext(m)}\n\nGive your independent read. JSON shape: {"headline": string (max 8 words), "body": string, "prob": number between 0 and 1, "evidence": [3 short strings, max 5 words each]}`;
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
  const user = `${marketContext(m)}\n\nYour read: ${openings[id].body}\n\nColleagues:\n${others}\n\nPick the colleague whose argument is weakest and challenge it. JSON: {"to": one of ${JSON.stringify(CORE_AGENTS.filter((o) => o !== id))}, "text": string}`;
  const out = parseJson<{ to: AgentId; text: string }>(await callClaude(system, user));
  if (!CORE_AGENTS.includes(out.to) || out.to === id) throw new Error(`${a.name} challenged an invalid colleague: ${out.to}`);
  return { to: out.to, text: String(out.text ?? "") };
}

/** Returns a copy of the market whose agent takes were written by the LLM. */
export async function withLiveTakes(m: Market): Promise<Market> {
  if (provider !== "anthropic") {
    if (m.live) throw new Error("Live markets need LLM_PROVIDER=anthropic and an ANTHROPIC_API_KEY.");
    return m;
  }
  try {
    const live = m.live ? await withLiveContext(m) : m;
    const ids = CORE_AGENTS as CoreId[];
    const ops = await Promise.all(ids.map((id) => opening(live, id)));
    const openings = Object.fromEntries(ids.map((id, i) => [id, ops[i]])) as Record<CoreId, Omit<AgentTake, "challenge">>;
    const chs = await Promise.all(ids.map((id) => challenge(live, id, openings)));
    const takes = Object.fromEntries(
      ids.map((id, i) => [id, { ...openings[id], prob: Math.min(0.99, Math.max(0.01, Number(openings[id].prob))), challenge: chs[i] }]),
    ) as Market["takes"];
    return { ...live, takes };
  } catch (err) {
    if (m.live) throw new Error(`The committee could not run: ${err instanceof Error ? err.message.slice(0, 200) : "unknown error"}`);
    console.error("[llm] falling back to scripted takes:", err);
    return m;
  }
}

/**
 * Labels each real post yes / no / neutral in one call, so Scout's tally means something.
 * Best-effort: on any failure (or in mock mode) the posts stay neutral and the debate still runs.
 */
export async function withStances(m: Market, posts: SourcePost[]): Promise<SourcePost[]> {
  if (provider !== "anthropic" || posts.length === 0) return posts;
  try {
    const system =
      "You classify social media posts for a prediction-market analysis committee. Reply with exactly one valid JSON object, with double-quoted keys and strings, no markdown, no code fences, and no text before or after it.";
    const list = posts.map((p, i) => `${i + 1}. ${p.text}`).join("\n");
    const user = `${marketContext(m)}\n\nPosts:\n${list}\n\nFor each numbered post, say whether it makes the YES outcome more likely ("yes"), less likely ("no"), or neither ("neutral"). JSON: {"stances": array of ${posts.length} strings, each "yes", "no" or "neutral", in post order}`;
    const out = parseJson<{ stances?: unknown }>(await callClaude(system, user));
    const stances: unknown[] = Array.isArray(out.stances) ? out.stances : [];
    if (stances.length !== posts.length) throw new Error("stance reply did not match the post count");
    return posts.map((p, i) => {
      const s = String(stances[i]).trim().toLowerCase();
      return { ...p, stance: s === "yes" || s === "no" ? s : "neutral" };
    });
  } catch (err) {
    console.error("[llm] stance pass failed, keeping posts neutral:", err);
    return posts;
  }
}
