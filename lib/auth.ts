import { createHash, randomBytes, scrypt as scryptCb, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { cookies } from "next/headers";
import { neon } from "@neondatabase/serverless";
import type { FollowedSource } from "./types";

/**
 * Accounts: email + password, database sessions, per-user follows. Server only.
 * Passwords are hashed with scrypt; the session cookie holds a random token and the
 * database stores only its SHA-256, so a leaked sessions table can't be replayed.
 */

const scrypt = promisify(scryptCb) as (pw: string, salt: Buffer, len: number, opts: { N: number; maxmem: number }) => Promise<Buffer>;
/** scrypt cost (OWASP: N=2^17, r=8, p=1). Stored with each hash, so raising it later keeps old hashes valid. */
const COST = 2 ** 17;
const MAX_FOLLOWS = 25;
const databaseUrl = process.env.DATABASE_URL;
const sql = databaseUrl ? neon(databaseUrl) : null;
const COOKIE = "mc_session";
const SESSION_DAYS = 30;

export interface User {
  id: number;
  email: string;
  pro: boolean;
  /** Set by hand in SQL. Admin debates count on /calibration and skip the debate limits. */
  admin: boolean;
}

function db(): NonNullable<typeof sql> {
  if (!sql) throw new Error("Accounts need DATABASE_URL to be set.");
  return sql;
}

export const accountsEnabled = () => sql !== null;

const derive = (password: string, salt: Buffer, len: number, N: number) =>
  scrypt(password.normalize("NFKC"), salt, len, { N, maxmem: 2 * 128 * N * 8 });

/** "N:salt:hash" in base64. */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = await derive(password, salt, 64, COST);
  return `${COST}:${salt.toString("base64")}:${hash.toString("base64")}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split(":");
  const N = parts.length === 3 ? Number(parts[0]) : 2 ** 14; // 2-part hashes were made with Node's default cost
  const [salt, hash] = parts.slice(-2).map((p) => Buffer.from(p, "base64"));
  if (!salt?.length || !hash?.length || ![2 ** 14, COST].includes(N)) return false;
  return timingSafeEqual(await derive(password, salt, hash.length, N), hash);
}

// Checked when the email has no account, so a miss takes as long as a wrong password.
let dummyHash: Promise<string> | undefined;

const tokenHash = (token: string) => createHash("sha256").update(token).digest("hex");

async function startSession(userId: number) {
  const token = randomBytes(32).toString("base64url");
  const expires = new Date(Date.now() + SESSION_DAYS * 864e5);
  await db()`DELETE FROM sessions WHERE user_id = ${userId} AND expires_at < now()`;
  await db()`INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (${tokenHash(token)}, ${userId}, ${expires.toISOString()})`;
  (await cookies()).set(COOKIE, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    expires,
  });
}

/** Creates the account and logs it in. Returns an error message, or null on success. */
export async function signUp(email: string, password: string): Promise<string | null> {
  const rows = await db()`
    INSERT INTO users (email, password_hash) VALUES (${email}, ${await hashPassword(password)})
    ON CONFLICT (email) DO NOTHING RETURNING id`;
  if (!rows.length) return "An account with that email already exists.";
  await startSession(Number(rows[0].id));
  return null;
}

export async function logIn(email: string, password: string): Promise<string | null> {
  const [row] = await db()`SELECT id, password_hash FROM users WHERE email = ${email}`;
  const ok = await verifyPassword(password, row ? String(row.password_hash) : await (dummyHash ??= hashPassword(randomBytes(16).toString("hex"))));
  if (!row || !ok) return "Wrong email or password.";
  await startSession(Number(row.id));
  return null;
}

export async function logOut() {
  const jar = await cookies();
  const token = jar.get(COOKIE)?.value;
  if (token && sql) await sql`DELETE FROM sessions WHERE token_hash = ${tokenHash(token)}`;
  jar.delete(COOKIE);
}

/** The logged-in user, or null. Never throws, so pages render when the database is down. */
export async function currentUser(): Promise<User | null> {
  const token = (await cookies()).get(COOKIE)?.value;
  if (!token || !sql) return null;
  try {
    const [row] = await sql`
      SELECT u.id, u.email, u.pro, u.admin FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = ${tokenHash(token)} AND s.expires_at > now()`;
    return row ? { id: Number(row.id), email: String(row.email), pro: Boolean(row.pro), admin: Boolean(row.admin) } : null;
  } catch (err) {
    console.error("[auth] session lookup failed:", err);
    return null;
  }
}

const VISITOR = "q_visitor";

/**
 * A random id for a logged-out visitor, set on first use, so their one free debate is counted per browser
 * rather than per IP (a whole classroom shares one IP). Clearing cookies resets it; the per-IP backstop
 * in lib/ratelimit.ts still applies. Only callable where cookies can be set (route handlers, actions).
 */
export async function visitorId(): Promise<string> {
  const jar = await cookies();
  const known = jar.get(VISITOR)?.value;
  if (known && /^[A-Za-z0-9_-]{16,64}$/.test(known)) return known;
  const id = randomBytes(18).toString("base64url");
  jar.set(VISITOR, id, { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax", path: "/", maxAge: 365 * 86400 });
  return id;
}

export async function grantPro(userId: number) {
  await db()`UPDATE users SET pro = true WHERE id = ${userId}`;
}

export async function getFollows(userId: number): Promise<FollowedSource[]> {
  const rows = await db()`SELECT source_id, platform, handle FROM follows WHERE user_id = ${userId} ORDER BY created_at`;
  return rows.map((r) => ({ id: String(r.source_id), platform: r.platform as FollowedSource["platform"], handle: String(r.handle) }));
}

/** Each follow is a feed fetch on every debate, so they're capped per user. Returns an error message, or null. */
export async function addFollow(userId: number, s: FollowedSource): Promise<string | null> {
  const rows = await db()`
    INSERT INTO follows (user_id, source_id, platform, handle)
    SELECT ${userId}, ${s.id.toLowerCase()}, ${s.platform}, ${s.handle}
    WHERE (SELECT count(*) FROM follows WHERE user_id = ${userId}) < ${MAX_FOLLOWS}
    ON CONFLICT DO NOTHING RETURNING source_id`;
  if (rows.length) return null;
  const [mine] = await db()`SELECT 1 FROM follows WHERE user_id = ${userId} AND source_id = ${s.id.toLowerCase()}`;
  return mine ? `You already follow ${s.handle}.` : `You can follow up to ${MAX_FOLLOWS} sources.`;
}

export async function removeFollow(userId: number, sourceId: string) {
  await db()`DELETE FROM follows WHERE user_id = ${userId} AND source_id = ${sourceId.toLowerCase()}`;
}
