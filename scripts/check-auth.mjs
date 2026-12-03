// Self-check for accounts. Run: npm run check:auth — no database: Postgres and cookies are faked in memory.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { mock } from "node:test";

const root = new URL("../", import.meta.url);
registerHooks({
  resolve(spec, ctx, next) {
    if (spec.startsWith("@/")) spec = new URL(spec.slice(2), root).href;
    try {
      return next(spec, ctx);
    } catch (err) {
      if (spec.startsWith(".") || spec.startsWith("file:")) return next(`${spec}.ts`, ctx);
      if (spec.startsWith("next/")) return next(`${spec}.js`, ctx); // next has no exports map
      throw err;
    }
  },
});

// In-memory tables, answering the handful of queries lib/auth.ts makes.
const users = [];
const sessions = [];
const follows = [];
const rate = [];
let ip = "1.1.1.1";
const fakeSql = (strings, ...v) => {
  const q = strings.join("$");
  let out = [];
  if (q.includes("FROM rate_events")) out = [{ n: rate.filter((r) => r.kind === v[0] && r.client === v[1] && r.at > Date.now() - v[2] * 60e3).length }];
  else if (q.includes("INSERT INTO rate_events")) rate.push({ kind: v[0], client: v[1], at: Date.now() });
  else if (q.includes("INSERT INTO users")) {
    if (!users.some((u) => u.email === v[0])) users.push({ id: users.length + 1, email: v[0], password_hash: v[1], pro: false });
    out = users.filter((u) => u.email === v[0] && u.password_hash === v[1]).map((u) => ({ id: u.id }));
  } else if (q.includes("SELECT id, password_hash FROM users")) out = users.filter((u) => u.email === v[0]);
  else if (q.includes("INSERT INTO sessions")) sessions.push({ token_hash: v[0], user_id: v[1], expires_at: new Date(v[2]) });
  else if (q.includes("FROM sessions s JOIN users")) {
    const s = sessions.find((s) => s.token_hash === v[0] && s.expires_at > new Date());
    out = s ? users.filter((u) => u.id === s.user_id) : [];
  } else if (q.includes("DELETE FROM sessions WHERE user_id")) sessions.splice(0, sessions.length, ...sessions.filter((s) => !(s.user_id === v[0] && s.expires_at < new Date())));
  else if (q.includes("DELETE FROM sessions")) sessions.splice(0, sessions.length, ...sessions.filter((s) => s.token_hash !== v[0]));
  else if (q.includes("UPDATE users SET pro")) users.find((u) => u.id === v[0]).pro = true;
  else if (q.includes("INSERT INTO follows")) {
    const mine = follows.filter((f) => f.user_id === v[0]).length;
    if (mine < v[5] && !follows.some((f) => f.user_id === v[0] && f.source_id === v[1])) {
      follows.push({ user_id: v[0], source_id: v[1], platform: v[2], handle: v[3] });
      out = [{ source_id: v[1] }];
    }
  } else if (q.includes("DELETE FROM follows")) follows.splice(0, follows.length, ...follows.filter((f) => !(f.user_id === v[0] && f.source_id === v[1])));
  else if (q.includes("SELECT 1 FROM follows")) out = follows.filter((f) => f.user_id === v[0] && f.source_id === v[1]);
  else if (q.includes("FROM follows")) out = follows.filter((f) => f.user_id === v[0]);
  else throw new Error(`unexpected query: ${q}`);
  return Promise.resolve(out);
};
mock.module("@neondatabase/serverless", { namedExports: { neon: () => fakeSql } });

// One browser's cookie jar.
const jar = new Map();
mock.module("next/headers.js", {
  namedExports: {
    headers: async () => new Headers({ "x-forwarded-for": `${ip}, 10.0.0.1` }),
    cookies: async () => ({
      get: (name) => (jar.has(name) ? { value: jar.get(name).value } : undefined),
      set: (name, value, opts) => jar.set(name, { value, ...opts }),
      delete: (name) => jar.delete(name),
    }),
  },
});
mock.module("next/navigation.js", { namedExports: { redirect: (to) => { throw Object.assign(new Error("NEXT_REDIRECT"), { to }); } } });
mock.module("next/cache.js", { namedExports: { revalidatePath: () => {} } });

process.env.DATABASE_URL = "postgres://fake";
process.env.PRO_CODE = "letmein";
const auth = await import("../lib/auth.ts");
const actions = await import("../app/actions/account.ts");
const { parseHandle, sourceInput, SUGGESTED_SOURCES } = await import("../lib/sources.ts");

const form = (o) => {
  const f = new FormData();
  for (const [k, val] of Object.entries(o)) f.set(k, val);
  return f;
};
const submit = async (o) => {
  try {
    return { error: await actions.authenticate(null, form(o)) };
  } catch (e) {
    if (e.message === "NEXT_REDIRECT") return { redirect: e.to };
    throw e;
  }
};

// Passwords: never stored in plain text, and only the right one verifies.
const h = await auth.hashPassword("hunter2hunter2");
assert.ok(!h.includes("hunter2"));
assert.ok(await auth.verifyPassword("hunter2hunter2", h));
assert.ok(!(await auth.verifyPassword("wrong-password", h)));
assert.ok(!(await auth.verifyPassword("x", "garbage")));

// Input validation happens before the database.
assert.equal((await submit({ email: "nope", password: "longenough", intent: "signup" })).error, "Enter a valid email.");
assert.equal((await submit({ email: "a@b.co", password: "short", intent: "signup" })).error, "Passwords are 8 to 200 characters.");

// Sign up logs you in and lands on `next`, but never off-site.
assert.deepEqual(await submit({ email: "A@B.co ", password: "password123", intent: "signup", next: "//evil.com" }), { redirect: "/following" });
const cookie = jar.get("mc_session");
assert.ok(cookie.httpOnly && cookie.sameSite === "lax", "session cookie is httpOnly + lax");
assert.ok(!sessions.some((s) => s.token_hash === cookie.value), "only the token's hash is stored");
assert.deepEqual(await auth.currentUser(), { id: 1, email: "a@b.co", pro: false, admin: false });

// Redirect targets that would normalize to another site stay on ours; normal paths survive.
for (const next of ["/.//evil.com", "/a/..//evil.com", "https://evil.com", "/\evil.com"]) {
  await actions.logOut();
  const { redirect: to } = await submit({ email: "a@b.co", password: "password123", intent: "login", next });
  // Stays on this site: one leading slash, and the browser resolves it to our own origin.
  assert.ok(!to.startsWith("//") && !to.startsWith("/" + String.fromCharCode(92)) && to.startsWith("/") && new URL(to, "https://ours.example").origin === "https://ours.example", `${next} -> ${to}`);
}
await actions.logOut();
assert.deepEqual(await submit({ email: "a@b.co", password: "password123", intent: "login", next: "/markets/x?a=1" }), { redirect: "/markets/x?a=1" });

// Same email again is refused; wrong password is refused with the same message as an unknown email.
assert.equal((await submit({ email: "a@b.co", password: "password123", intent: "signup" })).error, "An account with that email already exists.");
assert.equal((await submit({ email: "a@b.co", password: "wrongwrong", intent: "login" })).error, "Wrong email or password.");
assert.equal((await submit({ email: "who@b.co", password: "wrongwrong", intent: "login" })).error, "Wrong email or password.");

// Free users can't follow; a wrong code doesn't unlock Pro; the right one does.
assert.equal((await actions.follow("natesilver.net")).error, "Following is a Pro feature.");
assert.equal(await actions.redeemPro(null, form({ code: "nope" })), "That code isn't valid.");
assert.equal(await actions.redeemPro(null, form({ code: "letmein" })), null);
assert.equal((await auth.currentUser()).pro, true);

// Follows are validated on the server and saved per user.
for (const suggestion of SUGGESTED_SOURCES) {
  assert.deepEqual(parseHandle(sourceInput(suggestion)), {
    id: suggestion.id,
    platform: suggestion.platform,
    handle: suggestion.handle,
  });
}
assert.deepEqual((await actions.follow("natesilver.net")).source, { id: "substack:natesilver.net", platform: "substack", handle: "natesilver.net" });
assert.equal((await actions.follow("https://natesilver.net/p/some-post")).error, "You already follow natesilver.net.");
assert.deepEqual((await actions.follow("@APNews.com")).source, { id: "bluesky:apnews.com", platform: "bluesky", handle: "apnews.com" });
assert.deepEqual((await actions.follow("https://bsky.app/profile/karlwhelan.bsky.social")).source, { id: "bluesky:karlwhelan.bsky.social", platform: "bluesky", handle: "karlwhelan.bsky.social" });
assert.ok((await actions.follow("http://169.254.169.254/latest")).error, "an IP address is not a newsletter");
assert.ok((await actions.follow("@localhost")).error, "a Bluesky handle must be a domain");
// Without REDDIT_CLIENT_ID/SECRET, Reddit's public feeds don't answer, so subreddits are refused.
assert.ok((await actions.follow("r/Economics")).error, "Reddit is off unless configured");
assert.equal((await auth.getFollows(1)).length, 3);
for (const id of ["substack:natesilver.net", "bluesky:apnews.com", "bluesky:karlwhelan.bsky.social"]) await actions.unfollow(id);
assert.equal((await auth.getFollows(1)).length, 0);

// Log out ends the session server-side too, so a copied cookie stops working.
const stolen = jar.get("mc_session").value;
await actions.logOut();
assert.equal(await auth.currentUser(), null);
jar.set("mc_session", { value: stolen });
assert.equal(await auth.currentUser(), null);

// Log back in works.
assert.ok((await submit({ email: "a@b.co", password: "password123", intent: "login" })).redirect);
assert.equal((await auth.currentUser()).email, "a@b.co");

// Not logged in: no redeeming.
await actions.logOut();
assert.equal(await actions.redeemPro(null, form({ code: "letmein" })), "Log in first.");

// ---------- Hardening ----------
const time = async (f) => { const t = performance.now(); await f(); return performance.now() - t; };
const login = (email, password) => submit({ email, password, intent: "login" });

// Hashes carry their cost; old 2-part hashes (Node's default cost) still verify; unknown costs are refused.
assert.ok(h.startsWith(`${2 ** 17}:`), "hash stores its scrypt cost");
const { scryptSync, randomBytes } = await import("node:crypto");
const salt = randomBytes(16);
const legacy = `${salt.toString("base64")}:${scryptSync("oldpassword1", salt, 64).toString("base64")}`;
assert.ok(await auth.verifyPassword("oldpassword1", legacy), "legacy hash verifies");
assert.ok(!(await auth.verifyPassword("oldpassword1", `2:${legacy}`)), "a stored cost of 2 is refused, not trusted");
assert.ok(!(await auth.verifyPassword("oldpassword1", `${2 ** 30}:${legacy}`)), "a huge stored cost is refused (no memory DoS)");
// Unicode lookalikes normalize: the "ﬁ" ligature and "fi" are the same password.
assert.ok(await auth.verifyPassword("ﬁshﬁsh1", await auth.hashPassword("fishfish1")));

// ReDoS: a 1 MB email is rejected instantly instead of hanging the regex.
const huge = "a".repeat(1_000_000) + "@" + "a.".repeat(50_000);
assert.ok((await time(() => submit({ email: huge, password: "password123", intent: "login" }))) < 200, "long email rejected fast");
assert.ok((await time(() => submit({ email: "a@" + "a".repeat(250), password: "password123", intent: "login" }))) < 200);

// Timing: an unknown email costs a full scrypt, like a wrong password, so response time doesn't reveal accounts.
rate.length = 0;
await login("a@b.co", "warmupwarmup");
const wrongPw = await time(() => login("a@b.co", "wrongwrong1"));
const noUser = await time(() => login("nobody@b.co", "wrongwrong1"));
assert.ok(noUser > wrongPw * 0.5, `unknown email ${noUser.toFixed(0)}ms vs wrong password ${wrongPw.toFixed(0)}ms`);

// Brute force on one account from many IPs: 10 tries per 15 minutes, then even the right password waits.
rate.length = 0;
for (let i = 0; i < 10; i++) {
  ip = `9.9.9.${i}`;
  assert.equal((await login("a@b.co", `guess-${i}-xx`)).error, "Wrong email or password.");
}
ip = "9.9.9.200";
assert.equal((await login("a@b.co", "password123")).error, "Too many attempts. Wait 15 minutes and try again.");
assert.equal((await login("A@B.CO", "password123")).error, "Too many attempts. Wait 15 minutes and try again.", "email case can't dodge the limit");
assert.equal((await login("other@b.co", "password123")).error, "Wrong email or password.", "other accounts unaffected");

// Spraying many accounts from one IP: 20 attempts per 15 minutes.
rate.length = 0;
ip = "6.6.6.6";
for (let i = 0; i < 20; i++) assert.equal((await submit({ email: `u${i}@b.co`, password: "spraying1", intent: "login" })).error, "Wrong email or password.");
assert.equal((await login("a@b.co", "password123")).error, "Too many attempts. Wait 15 minutes and try again.");
ip = "7.7.7.7";
assert.ok((await login("a@b.co", "password123")).redirect, "a different IP still logs in");

// Sign-up spam: 5 accounts per IP per hour.
rate.length = 0;
ip = "5.5.5.5";
for (let i = 0; i < 5; i++) assert.ok((await submit({ email: `new${i}@b.co`, password: "password123", intent: "signup" })).redirect);
assert.equal((await submit({ email: "new9@b.co", password: "password123", intent: "signup" })).error, "Too many attempts. Wait 15 minutes and try again.");
assert.ok(!users.some((u) => u.email === "new9@b.co"), "blocked signup created nothing");

// Pro code guessing: 5 per hour per user (logged in as new4 from the signup above).
rate.length = 0;
for (let i = 0; i < 5; i++) assert.equal(await actions.redeemPro(null, form({ code: `guess${i}` })), "That code isn't valid.");
assert.equal(await actions.redeemPro(null, form({ code: "letmein" })), "Too many tries. Wait an hour and try again.");
assert.equal((await auth.currentUser()).pro, false, "the right code after the limit doesn't unlock");

// Expired sessions don't log you in.
const me = await auth.currentUser();
for (const s of sessions) if (s.user_id === me.id) s.expires_at = new Date(Date.now() - 1000);
assert.equal(await auth.currentUser(), null, "expired session rejected");

// Follow cap: 25 per user; junk input types don't crash.
rate.length = 0;
ip = "8.8.8.8";
await login("a@b.co", "password123");
for (let i = 0; i < 25; i++) assert.ok((await actions.follow(`news${String(i).padStart(2, "0")}.example.com`)).source, `follow ${i}`);
assert.equal((await actions.follow("onemore.example.com")).error, "You can follow up to 25 sources.");
assert.equal((await actions.follow("news00.example.com")).error, "You already follow news00.example.com.");
assert.ok((await actions.follow(12345)).error);
assert.ok((await actions.follow("r/" + "x".repeat(100_000))).error);

console.log("auth: all checks passed");
