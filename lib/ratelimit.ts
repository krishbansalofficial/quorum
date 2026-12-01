import { neon } from "@neondatabase/serverless";

/**
 * Rate limits, counted in Postgres so they hold across serverless instances.
 * Without DATABASE_URL (local dev) nothing is limited.
 */

const databaseUrl = process.env.DATABASE_URL;
const sql = databaseUrl ? neon(databaseUrl) : null;
const PER_CLIENT_HOURLY = Number(process.env.DEBATES_PER_HOUR ?? 6);
const GLOBAL_DAILY = Number(process.env.DEBATES_PER_DAY ?? 150);
const VISITOR_DAILY = Number(process.env.VISITOR_DEBATES ?? 1);
const VISITORS_PER_IP_HOUR = Number(process.env.VISITORS_PER_IP_HOUR ?? 30);

/**
 * Records one `kind` event for `key` unless `key` already has `max` in the last `minutes`.
 * Returns true when over the limit (nothing recorded).
 */
export async function overLimit(kind: string, key: string, max: number, minutes: number): Promise<boolean> {
  if (!sql) return false;
  // ponytail: count-then-insert can let a burst of parallel requests slip a few over the cap; fine at this scale.
  const [r] = await sql`
    SELECT count(*) AS n FROM rate_events
    WHERE kind = ${kind} AND client = ${key} AND at > now() - make_interval(mins => ${minutes})`;
  if (Number(r.n) >= max) return true;
  await sql`INSERT INTO rate_events (kind, client) VALUES (${kind}, ${key})`;
  return false;
}

/** Who is asking for a debate. Visitors are counted by their browser cookie, with a looser per-IP backstop. */
export type Debater = { kind: "admin" } | { kind: "user"; id: number } | { kind: "visitor"; id: string; ip: string };

export interface Refusal {
  message: string;
  /** True when signing up would let them run more (a visitor who has used their free debate). */
  signup: boolean;
}

/**
 * Caps paid debates: each one makes ~9 Claude calls on our key. Admins are never capped. Everyone else
 * shares the site-wide daily cap; accounts get DEBATES_PER_HOUR; a visitor gets VISITOR_DEBATES a day
 * per browser, and at most VISITORS_PER_IP_HOUR an hour from one network.
 */
export async function claimDebate(who: Debater): Promise<Refusal | null> {
  if (!sql || who.kind === "admin") return null;
  const refuse = (message: string, signup = false): Refusal => ({ message, signup });
  const [day] = await sql`SELECT count(*) AS n FROM rate_events WHERE kind = 'debate' AND at > now() - interval '1 day'`;
  if (Number(day.n) >= GLOBAL_DAILY) return refuse("Quorum has hit today's debate limit. Saved debates are still readable; try a new one tomorrow.");
  if (who.kind === "user") {
    if (await overLimit("debate", `user:${who.id}`, PER_CLIENT_HOURLY, 60)) return refuse(`You can run ${PER_CLIENT_HOURLY} debates an hour. Try again later.`);
  } else {
    // Checked before the browser's own count so a refused network doesn't use up the visitor's free debate.
    const [ip] = await sql`SELECT count(*) AS n FROM rate_events WHERE kind = 'debate-ip' AND client = ${`ip:${who.ip}`} AND at > now() - interval '1 hour'`;
    if (Number(ip.n) >= VISITORS_PER_IP_HOUR) return refuse("Lots of people on your network are running debates. Sign up to run your own.", true);
    if (await overLimit("debate", `visitor:${who.id}`, VISITOR_DAILY, 24 * 60)) {
      return refuse(`You've used your free debate${VISITOR_DAILY === 1 ? "" : "s"} for today. Sign up (free) to run more.`, true);
    }
    // Counted under the IP too, for the backstop above. Not under kind 'debate', or it would count twice site-wide.
    await sql`INSERT INTO rate_events (kind, client) VALUES ('debate-ip', ${`ip:${who.ip}`})`;
  }
  // ponytail: prunes old rows on the paid path only; a cron job if the table ever gets big.
  if (Math.random() < 0.02) await sql`DELETE FROM rate_events WHERE at < now() - interval '2 days'`;
  return null;
}

/** The caller's IP as reported by the host's proxy. Vercel overwrites x-forwarded-for, so clients can't spoof it there. */
export function clientIp(h: Headers): string {
  return h.get("x-forwarded-for")?.split(",")[0].trim() || h.get("x-real-ip") || "unknown";
}
