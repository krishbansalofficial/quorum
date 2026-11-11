import { parseJson } from "../lib/json.ts";
import { readFile } from "node:fs/promises";

try {
  const env = await readFile(".env.local", "utf8");
  for (const line of env.split(/\r?\n/)) {
    const match = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (match && !process.env[match[1]]) process.env[match[1]] = match[2];
  }
} catch {
  // Environment variables may be supplied by the shell or CI.
}

const cases = [
  '{"headline":"Clear signal","body":"Evidence is mixed.","prob":0.6,"evidence":["One","Two","Three"]}',
  '```json\n{"to":"quinn","text":"The evidence is incomplete."}\n```',
  'Here is the result:\n{"headline":"Trailing comma","body":"Still valid enough.","prob":0.4,"evidence":["One","Two",]}\n',
];

for (const sample of cases) {
  const parsed = parseJson(sample);
  if (!parsed || typeof parsed !== "object") throw new Error("Parser returned a non-object");
}
console.log(`Parser checks passed (${cases.length})`);

const key = process.env.ANTHROPIC_API_KEY;
if (!key) {
  console.log("Live API check skipped: ANTHROPIC_API_KEY is not set");
  process.exit(0);
}

const response = await fetch("https://api.anthropic.com/v1/messages", {
  method: "POST",
  headers: {
    "content-type": "application/json",
    "x-api-key": key,
    "anthropic-version": "2023-06-01",
  },
  body: JSON.stringify({
    model: process.env.ANTHROPIC_MODEL ?? "claude-haiku-5-5",
    max_tokens: 120,
    system: "Return exactly one valid JSON object. No markdown or extra text.",
    messages: [{ role: "user", content: 'Return {"ok":true,"prob":0.5}.' }],
  }),
  signal: AbortSignal.timeout(30000),
});

if (!response.ok) throw new Error(`Anthropic API ${response.status}: ${await response.text()}`);
const data = await response.json();
const text = data.content?.map((part) => part.text ?? "").join("");
const result = parseJson(text);
if (result.ok !== true || typeof result.prob !== "number") {
  throw new Error("Live API returned an unexpected JSON shape");
}
console.log("Live API check passed");
