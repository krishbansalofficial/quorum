import { neon } from "@neondatabase/serverless";

/**
 * Rate limits, counted in Postgres so they hold across serverless instances.
 * Without DATABASE_URL (local dev) nothing is limited.
 */

const databaseUrl = process.env.DATABASE_URL;
const sql = databaseUrl ? neon(databaseUrl) : null;
const PER_CLIENT_HOURLY = Number(process.env.DEBATES_PER_HOUR ?? 6);
const GLOBAL_DAILY = Number(process.env.DEBATES_PER_DAY ?? 150);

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

/** Caps paid debates: each one makes ~9 Claude calls on our key. `client` is "user:<id>" or "ip:<address>". */
export async function claimDebate(client: string): Promise<string | null> {
  if (!sql) return null;
  const [day] = await sql`SELECT count(*) AS n FROM rate_events WHERE kind = 'debate' AND at > now() - interval '1 day'`;
  if (Number(day.n) >= GLOBAL_DAILY) return "The demo has hit today's debate limit. Try again tomorrow.";
  if (await overLimit("debate", client, PER_CLIENT_HOURLY, 60)) return `You can run ${PER_CLIENT_HOURLY} debates an hour. Try again later.`;
  // ponytail: prunes old rows on the paid path only; a cron job if the table ever gets big.
  if (Math.random() < 0.02) await sql`DELETE FROM rate_events WHERE at < now() - interval '2 days'`;
  return null;
}

/** The caller's IP as reported by the host's proxy. Vercel overwrites x-forwarded-for, so clients can't spoof it there. */
export function clientIp(h: Headers): string {
  return h.get("x-forwarded-for")?.split(",")[0].trim() || h.get("x-real-ip") || "unknown";
}
