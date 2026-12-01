// Self-check for the debate limits (lib/ratelimit.ts). Run: npm run check:limits — no database, no network.
import assert from "node:assert/strict";
import { mock } from "node:test";

// In-memory rate_events, answering the queries claimDebate makes.
const rows = [];
const fakeSql = (strings, ...v) => {
  const q = strings.join("$");
  const since = (mins) => rows.filter((r) => r.at > Date.now() - mins * 60e3);
  let out = [];
  if (q.includes("INSERT INTO rate_events") && q.includes("'debate-ip'")) rows.push({ kind: "debate-ip", client: v[0], at: Date.now() });
  else if (q.includes("INSERT INTO rate_events")) rows.push({ kind: v[0], client: v[1], at: Date.now() });
  else if (q.includes("kind = 'debate-ip'")) out = [{ n: since(60).filter((r) => r.kind === "debate-ip" && r.client === v[0]).length }];
  else if (q.includes("interval '1 day'")) out = [{ n: since(1440).filter((r) => r.kind === "debate").length }];
  else if (q.includes("FROM rate_events")) out = [{ n: since(v[2]).filter((r) => r.kind === v[0] && r.client === v[1]).length }];
  else if (q.includes("DELETE")) out = [];
  else throw new Error(`unexpected query: ${q}`);
  return Promise.resolve(out);
};
mock.module("@neondatabase/serverless", { namedExports: { neon: () => fakeSql } });

process.env.DATABASE_URL = "postgres://fake";
process.env.DEBATES_PER_HOUR = "3";
process.env.DEBATES_PER_DAY = "8";
process.env.VISITORS_PER_IP_HOUR = "2";
const { claimDebate } = await import("../lib/ratelimit.ts");

// A visitor gets one free debate per browser, then is told to sign up.
assert.equal(await claimDebate({ kind: "visitor", id: "browser-a", ip: "1.1.1.1" }), null);
const again = await claimDebate({ kind: "visitor", id: "browser-a", ip: "1.1.1.1" });
assert.equal(again.signup, true, "second free debate refused with a sign-up prompt");

// A second browser on the same network still gets one, until the network backstop.
assert.equal(await claimDebate({ kind: "visitor", id: "browser-b", ip: "1.1.1.1" }), null);
const crowded = await claimDebate({ kind: "visitor", id: "browser-c", ip: "1.1.1.1" });
assert.equal(crowded.signup, true, "per-network backstop");
// The refused browser-c didn't use up its free debate.
assert.equal(rows.filter((r) => r.client === "visitor:browser-c").length, 0);

// Accounts: DEBATES_PER_HOUR each.
for (let i = 0; i < 3; i++) assert.equal(await claimDebate({ kind: "user", id: 7 }), null);
const capped = await claimDebate({ kind: "user", id: 7 });
assert.match(capped.message, /3 debates an hour/);
assert.equal(capped.signup, false);

// Admins skip every limit, including the daily one, and aren't counted.
const before = rows.length;
for (let i = 0; i < 20; i++) assert.equal(await claimDebate({ kind: "admin" }), null);
assert.equal(rows.length, before);

// The site-wide daily cap stops everyone else.
for (let i = 0; i < 3; i++) await claimDebate({ kind: "user", id: 100 + i });
const daily = await claimDebate({ kind: "user", id: 999 });
assert.match(daily.message, /today's debate limit/);

console.log("limits: all checks passed");
