import { AGENTS, CORE_AGENTS } from "./agents";
import type { AgentId, AgentTake, Market } from "./types";

/**
 * LLM provider layer.
 *
 * LLM_PROVIDER=mock (default): the scripted takes in lib/markets.ts are used.
 * LLM_PROVIDER=anthropic: each specialist writes its own opening read, then
 * (in a second pass, after seeing everyone's openings) picks a colleague to
 * challenge. The debate engine's rounds, revision rule and weighting stay the same.
 *
 * Any error falls back to the scripted takes so a live demo never breaks.
 */

export const provider = (process.env.LLM_PROVIDER ?? "mock").toLowerCase();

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
      model: process.env.ANTHROPIC_MODEL ?? "claude-haiku-5-5",
      max_tokens: 600,
      system,
      messages: [{ role: "user", content: user }],
    }),
  });
  if (!res.ok) throw new Error(`Anthropic API ${res.status}: ${await res.text()}`);
  const data = (await res.json()) as { content: { type: string; text?: string }[] };
  return data.content.map((c) => c.text ?? "").join("");
}

function parseJson<T>(raw: string): T {
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  return JSON.parse(raw.slice(start, end + 1)) as T;
}

const marketContext = (m: Market) =>
  `Market: ${m.question}\nResolution: ${m.description}\nCrowd price for YES: ${Math.round(m.marketProb * 100)}%\nResolves: ${m.resolves}\nSignals: ${m.signals.map((s) => `${s.label}: ${s.value} (${s.note})`).join("; ")}`;

async function opening(m: Market, id: CoreId) {
  const a = AGENTS[id];
  const system = `You are ${a.name}, the ${a.role} on a prediction-market analysis committee. ${a.brief} Write for casual readers with no finance background: plain English, no jargon, at most 3 sentences. Reply with JSON only.`;
  const user = `${marketContext(m)}\n\nGive your independent read. JSON shape: {"headline": string (max 8 words), "body": string, "prob": number between 0 and 1, "evidence": [3 short strings, max 5 words each]}`;
  return parseJson<Omit<AgentTake, "challenge">>(await callClaude(system, user));
}

async function challenge(m: Market, id: CoreId, openings: Record<CoreId, Omit<AgentTake, "challenge">>) {
  const a = AGENTS[id];
  const others = CORE_AGENTS.filter((o) => o !== id)
    .map((o) => `${o} (${AGENTS[o].name}, ${AGENTS[o].role}) said ${Math.round(openings[o as CoreId].prob * 100)}%: ${openings[o as CoreId].body}`)
    .join("\n");
  const system = `You are ${a.name}, the ${a.role}. You are cross-examining colleagues. Be pointed but fair, one or two sentences, address them by name. Reply with JSON only.`;
  const user = `${marketContext(m)}\n\nYour read: ${openings[id].body}\n\nColleagues:\n${others}\n\nPick the colleague whose argument is weakest and challenge it. JSON: {"to": one of ${JSON.stringify(CORE_AGENTS.filter((o) => o !== id))}, "text": string}`;
  return parseJson<{ to: AgentId; text: string }>(await callClaude(system, user));
}

/** Returns a copy of the market whose agent takes were written by the LLM. */
export async function withLiveTakes(m: Market): Promise<Market> {
  if (provider !== "anthropic") return m;
  try {
    const ids = CORE_AGENTS as CoreId[];
    const ops = await Promise.all(ids.map((id) => opening(m, id)));
    const openings = Object.fromEntries(ids.map((id, i) => [id, ops[i]])) as Record<CoreId, Omit<AgentTake, "challenge">>;
    const chs = await Promise.all(ids.map((id) => challenge(m, id, openings)));
    const takes = Object.fromEntries(
      ids.map((id, i) => [id, { ...openings[id], prob: Math.min(0.99, Math.max(0.01, Number(openings[id].prob))), challenge: chs[i] }]),
    ) as Market["takes"];
    return { ...m, takes };
  } catch (err) {
    console.error("[llm] falling back to scripted takes:", err);
    return m;
  }
}
