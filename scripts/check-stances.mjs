// Self-check for the stance pass (labelStances) and its wiring into the debate route.
// Run: npm run check:stances   — no network, no API spend: fetch and the data modules are faked.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { mock, test } from "node:test";

// lib/ uses extensionless imports and the "@/" alias, which Next resolves but bare Node does not.
const root = new URL("../", import.meta.url);
registerHooks({
  resolve(spec, ctx, next) {
    if (spec.startsWith("@/")) spec = new URL(spec.slice(2), root).href;
    try {
      return next(spec, ctx);
    } catch (err) {
      if (spec.startsWith(".") || spec.startsWith("file:")) return next(`${spec}.ts`, ctx);
      throw err;
    }
  },
});

process.env.LLM_PROVIDER = "anthropic";
process.env.ANTHROPIC_API_KEY = "test-key";
process.env.MOCK_STREAM_DELAY_MS = "0";

const { getMarket } = await import("../lib/markets.ts");
const demo = getMarket("fed-december-cut");
const market = { ...demo, live: true, id: "pm-test" };

const post = (text, i) => ({ sourceId: "reddit:r/Economics", author: `u/p${i}`, text, stance: "neutral", marketIds: [market.id], ago: "1h", engagement: "via Reddit" });
const POSTS = ["Cut is locked in", "Wage growth says no cut", "Anyone watching the game?"].map(post);

/** Fakes the Anthropic API. `reply` gets the parsed request body and returns the model's text (or a Response). */
let calls = [];
function fakeClaude(reply) {
  calls = [];
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push({ url: String(url), body });
    const out = await reply(body);
    if (out instanceof Response) return out;
    return Response.json({ content: [{ type: "text", text: out }], stop_reason: "end_turn" });
  };
}
const isStanceCall = (body) => body.system.includes("You label posts");

// Mock the route's side-effect modules before anything imports them.
mock.module(new URL("lib/providers.ts", root).href, {
  namedExports: { loadMarket: async () => market, withLiveContext: async (m) => m },
});
mock.module(new URL("lib/reddit.ts", root).href, {
  // Reddit as if configured, so these checks exercise the labelling of its posts.
  namedExports: { redditEnabled: true, redditPosts: async () => POSTS.map((p) => ({ ...p })), retryAfterMs: () => null, plain: (s) => s, ago: () => "1h", searchTerms: () => "" },
});
mock.module(new URL("lib/substack.ts", root).href, { namedExports: { substackPosts: async () => [] } });
mock.module(new URL("lib/bluesky.ts", root).href, { namedExports: { blueskyPosts: async () => [] } });
let recorded = [];
mock.module(new URL("lib/calibration.ts", root).href, {
  namedExports: {
    recordCall: async (...args) => void recorded.push(args),
    currentCalibration: async () => ({ weights: { quinn: 0.3, mara: 0.25, atlas: 0.25, rhea: 0.2 }, crowdWeight: 0.5, record: null, current: { method: "v3-argued", resolved: 0, committeeBrier: null, crowdBrier: null, beatsCrowd: false } }),
  },
});

// The route reads the plan and follows from the session; fake it. `sessionPro` is set per debate.
let sessionPro = false;
mock.module(new URL("lib/auth.ts", root).href, {
  namedExports: {
    currentUser: async () => ({ id: 1, email: "t@example.com", pro: sessionPro }),
    getFollows: async () => [{ id: "reddit:r/economics", platform: "reddit", handle: "r/Economics" }],
    visitorId: async () => "test",
  },
});
mock.module(new URL("lib/ratelimit.ts", root).href, { namedExports: { claimDebate: async () => null, clientIp: () => "test" } });

const { labelStances: withStances } = await import("../lib/llm.ts");
const { buildDebate } = await import("../lib/engine.ts");
const { POST } = await import("../app/api/debate/[id]/route.ts");

// Silence the expected "[llm] stance labelling failed" logs; count them instead.
let failures = 0;
console.error = () => void failures++;

test("labels each post from the model's reply", async () => {
  fakeClaude(() => '{"labels": ["yes", "no", "neutral"]}');
  const out = await withStances(market, POSTS);
  assert.deepEqual(out.map((p) => p.stance), ["yes", "no", "neutral"]);
  assert.equal(calls.length, 1, "one call for all posts, not one per post");
});

test("sends the market and every numbered post in one request", async () => {
  fakeClaude(() => '{"labels": ["yes", "no", "neutral"]}');
  await withStances(market, POSTS);
  const { url, body } = calls[0];
  assert.equal(url, "https://api.anthropic.com/v1/messages");
  const user = body.messages[0].content;
  assert.ok(user.includes(market.question));
  POSTS.forEach((p, i) => assert.ok(user.includes(`${i}. ${p.author}: ${p.text}`), `post ${i} missing`));
  assert.ok(user.includes("[3 strings]"));
});

test("accepts code fences, upper case and stray whitespace", async () => {
  fakeClaude(() => '```json\n{"labels": ["YES", " No ", "Neutral"]}\n```');
  const out = await withStances(market, POSTS);
  assert.deepEqual(out.map((p) => p.stance), ["yes", "no", "neutral"]);
});

test("off-topic posts are dropped", async () => {
  fakeClaude(() => '{"labels": ["yes", "off-topic", "no"]}');
  const out = await withStances(market, POSTS);
  assert.deepEqual(out.map((p) => p.text), [POSTS[0].text, POSTS[2].text]);
  assert.deepEqual(out.map((p) => p.stance), ["yes", "no"]);
});

test("unknown labels become neutral", async () => {
  fakeClaude(() => '{"labels": ["maybe", null, 1]}');
  const out = await withStances(market, POSTS);
  assert.deepEqual(out.map((p) => p.stance), ["neutral", "neutral", "neutral"]);
});

test("keeps other fields and does not mutate the input", async () => {
  fakeClaude(() => '{"labels": ["yes", "no", "neutral"]}');
  const input = POSTS.map((p) => ({ ...p }));
  const out = await withStances(market, input);
  assert.deepEqual(input.map((p) => p.stance), ["neutral", "neutral", "neutral"]);
  out.forEach((p, i) => assert.deepEqual({ ...p, stance: "neutral" }, input[i]));
});

const fallbackCases = {
  "too few labels": () => '{"labels": ["yes", "no"]}',
  "too many labels": () => '{"labels": ["yes", "no", "yes", "no"]}',
  "labels is not an array": () => '{"labels": "yes"}',
  "missing labels key": () => '{"stances": ["yes", "no", "neutral"]}',
  "no JSON at all": () => "I think they all lean yes.",
  "broken JSON": () => '{"labels": ["yes", "no"',
  "HTTP 401 bad key": () => new Response("invalid x-api-key", { status: 401 }),
  "HTTP 500": () => new Response("overloaded", { status: 500 }),
  "network error": () => {
    throw new TypeError("fetch failed");
  },
  "reply cut off (max_tokens)": () => Response.json({ content: [{ type: "text", text: '{"labels": ["yes"' }], stop_reason: "max_tokens" }),
  "refusal": () => Response.json({ content: [], stop_reason: "refusal" }),
};
for (const [name, reply] of Object.entries(fallbackCases)) {
  test(`falls back to neutral without throwing: ${name}`, async () => {
    fakeClaude(reply);
    const before = failures;
    const out = await withStances(market, POSTS);
    assert.deepEqual(out, POSTS);
    assert.equal(failures, before + 1, "the failure is logged");
  });
}

test("no posts means no API call", async () => {
  fakeClaude(() => assert.fail("should not call the API"));
  assert.deepEqual(await withStances(market, []), []);
  assert.equal(calls.length, 0);
});

test("engine: labels move Scout's tally and probability", () => {
  const takes = demo.takes;
  const neutral = buildDebate({ ...market, takes }, { pro: true, posts: POSTS });
  const yesHeavy = buildDebate({ ...market, takes }, { pro: true, posts: POSTS.map((p) => ({ ...p, stance: "yes" })) });
  const scout = (s) => s.rounds.flatMap((r) => r.messages).find((m) => m.id === "r1-scout");
  assert.match(scout(neutral).text, /0 lean yes, 0 lean no/);
  assert.equal(scout(neutral).headline, "Your sources are split");
  assert.match(scout(yesHeavy).text, /3 lean yes, 0 lean no/);
  assert.equal(scout(yesHeavy).headline, "Your sources lean yes");
  assert.ok(scout(yesHeavy).prob > scout(neutral).prob);
});

/** Runs the real route with a faked Claude that writes takes and labels posts. */
async function runRoute(stances, { pro = true } = {}) {
  recorded = [];
  fakeClaude((body) => {
    if (isStanceCall(body)) return typeof stances === "function" ? stances() : JSON.stringify({ labels: stances });
    if (body.system.includes("cross-examining")) {
      const to = body.messages[0].content.match(/"to": one of (\[[^\]]*\])/)[1];
      return JSON.stringify({ to: JSON.parse(to)[0], text: "Your read ignores the data." });
    }
    return '{"headline": "Close call", "body": "Could go either way.", "prob": 0.5, "evidence": ["a", "b", "c"]}';
  });
  sessionPro = pro;
  // The body claims Pro and an internal host on purpose: the route must ignore both and trust only the session.
  const forged = { pro: true, follows: [{ id: "substack:169.254.169.254", platform: "substack", handle: "169.254.169.254" }] };
  const req = new Request("http://test/api/debate/pm-test", { method: "POST", body: JSON.stringify(forged) });
  const res = await POST(req, { params: Promise.resolve({ id: "pm-test" }) });
  const events = (await res.text()).split("\n\n").filter(Boolean).map((l) => JSON.parse(l.replace(/^data: /, "")));
  return { events, stanceCalls: calls.filter((c) => isStanceCall(c.body)).length };
}
const scoutText = (events) =>
  events.filter((e) => e.type === "delta" && e.id === "r1-scout").map((e) => e.text).join("") ||
  JSON.stringify(events.filter((e) => JSON.stringify(e).includes("r1-scout")));

test("route: labelled posts reach Scout and the stream has no error", async () => {
  const { events, stanceCalls } = await runRoute(["yes", "yes", "no"]);
  assert.equal(events.find((e) => e.type === "error"), undefined);
  assert.equal(stanceCalls, 1);
  assert.match(scoutText(events), /2 lean yes, 1 lean no/);
  assert.equal(recorded.length, 1, "the live call is still recorded for calibration");
});

test("route: a failed stance pass still finishes the debate with neutral posts", async () => {
  const { events, stanceCalls } = await runRoute(() => new Response("bad", { status: 400 }));
  assert.equal(events.find((e) => e.type === "error"), undefined);
  assert.equal(stanceCalls, 1);
  assert.match(scoutText(events), /0 lean yes, 0 lean no/);
});

test("route: without Pro there are no posts and no stance call", async () => {
  const { events, stanceCalls } = await runRoute(["yes", "yes", "no"], { pro: false });
  assert.equal(events.find((e) => e.type === "error"), undefined);
  assert.equal(stanceCalls, 0);
});
