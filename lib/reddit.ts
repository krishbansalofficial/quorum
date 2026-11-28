import type { FollowedSource, Market, SourcePost } from "./types";

/**
 * Real Reddit posts for Scout, from each followed subreddit's search.
 * With REDDIT_CLIENT_ID / REDDIT_CLIENT_SECRET set, it uses an app-only OAuth token
 * against oauth.reddit.com (JSON). Without them it falls back to the keyless search RSS,
 * which Reddit mostly answers with 403/429. Results are cached in-process,
 * concurrent requests are deduplicated, and transient failures can reuse stale data.
 */

const MAX_SUBS = 3;
const PER_SUB = 4;
const UA = "web:market-consensus:v0.1 (class project)";
const CACHE_TTL_MS = 15 * 60 * 1000;
const STALE_TTL_MS = 60 * 60 * 1000;
const MAX_ATTEMPTS = 2;
const RETRY_BASE_MS = 500;
const MAX_RETRY_WAIT_MS = 10 * 1000;

interface FeedCacheEntry {
  xml: string;
  fetchedAt: number;
}

const CLIENT_ID = process.env.REDDIT_CLIENT_ID;
const CLIENT_SECRET = process.env.REDDIT_CLIENT_SECRET;

/**
 * Reddit is offered as a source only with an OAuth app configured: the keyless RSS now answers
 * 403/404/429 almost every time, so without keys a followed subreddit would silently read nothing.
 */
export const redditEnabled = !!(CLIENT_ID && CLIENT_SECRET);
let token: { value: string; expiresAt: number } | null = null;

/** App-only (client_credentials) token, reused until a minute before it expires. */
async function accessToken(): Promise<string | null> {
  if (!CLIENT_ID || !CLIENT_SECRET) return null;
  if (token && token.expiresAt > Date.now()) return token.value;
  try {
    const res = await fetch("https://www.reddit.com/api/v1/access_token", {
      method: "POST",
      headers: {
        Authorization: `Basic ${Buffer.from(`${CLIENT_ID}:${CLIENT_SECRET}`).toString("base64")}`,
        "Content-Type": "application/x-www-form-urlencoded",
        "User-Agent": UA,
      },
      body: "grant_type=client_credentials",
      cache: "no-store",
      signal: AbortSignal.timeout(6000),
    });
    if (!res.ok) {
      console.error(`[reddit] OAuth token request failed: Reddit responded ${res.status}`);
      return null;
    }
    const { access_token, expires_in } = (await res.json()) as { access_token?: string; expires_in?: number };
    if (!access_token) return null;
    token = { value: access_token, expiresAt: Date.now() + ((expires_in ?? 3600) - 60) * 1000 };
    return token.value;
  } catch (err) {
    console.error("[reddit] OAuth token request failed:", err);
    return null;
  }
}

const feedCache = new Map<string, FeedCacheEntry>();
const inFlight = new Map<string, Promise<string | null>>();
const cooldowns = new Map<string, number>();

const STOP = new Set(
  "will the a an of in on at by to for be is are was before after than this that with from and or not who what which when how does do did its it end 2025 2026 2027 2028 2029 2030 yes no".split(" "),
);

// Words that recur across many markets: they can support a match but never make one alone,
// or "next prime minister" would match every prime minister in the news.
const GENERIC = new Set(
  "next win wins winner nomination nominee presidential president prime minister election primary governor candidate party democratic republican cast film actor actress growth year per above below more less announce become leave release".split(" "),
);

/**
 * Scores how well a post matches a market question: how many of the question's distinctive words it
 * contains as whole words (plurals allowed). Zero unless it has at least two of them and one is
 * specific (a name, place or subject, not "next" or "nomination"). Used for newsletter and Bluesky posts.
 */
export function keywordScore(question: string): (text: string) => number {
  const terms = searchTerms(question, 8).split(" ").filter(Boolean);
  const words = terms.map((t) => ({ specific: !GENERIC.has(t), re: new RegExp(`\\b${t}(?:s|es)?\\b`, "i") }));
  const need = Math.min(2, terms.length);
  return (text) => {
    if (!words.length) return 0;
    const hits = words.filter((w) => w.re.test(text));
    return hits.length >= need && hits.some((h) => h.specific) ? hits.length : 0;
  };
}

/** The question's distinctive words. Reddit search ANDs its terms, so it keeps the default of three. */
export function searchTerms(question: string, max = 3): string {
  return question
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length > 2 && !STOP.has(w))
    .slice(0, max)
    .join(" ");
}

const tag = (xml: string, name: string) => xml.match(new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`))?.[1] ?? "";
const decode = (s: string) =>
  s
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    // Numeric entities (Substack writes dashes and curly quotes as &#8212; &#8217; …).
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&amp;/g, "&");
export const plain = (html: string) => decode(decode(html).replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();

export function ago(iso: string): string {
  const hours = (Date.now() - new Date(iso).getTime()) / 3.6e6;
  if (!Number.isFinite(hours)) return "recently";
  return hours < 1 ? "just now" : hours < 48 ? `${Math.round(hours)}h` : `${Math.round(hours / 24)}d`;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Returns the server's retry delay in milliseconds, if it supplied one. */
export function retryAfterMs(value: string | null, now = Date.now()): number | null {
  if (!value) return null;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.round(seconds * 1000);
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? Math.max(0, timestamp - now) : null;
}

function cacheKey(subreddit: string, query: string): string {
  return `${subreddit.toLowerCase()}:${query}`;
}

function cachedFeed(key: string, maxAge: number): string | null {
  const entry = feedCache.get(key);
  if (!entry || Date.now() - entry.fetchedAt > maxAge) return null;
  return entry.xml;
}

function retryDelay(attempt: number, retryAfter: number | null): number {
  return retryAfter ?? Math.min(MAX_RETRY_WAIT_MS, RETRY_BASE_MS * 2 ** attempt);
}

async function fetchFeed(url: string, key: string, subreddit: string, bearer: string | null): Promise<string | null> {
  const fresh = cachedFeed(key, CACHE_TTL_MS);
  if (fresh) return fresh;

  const cooldownUntil = cooldowns.get(key) ?? 0;
  if (cooldownUntil > Date.now()) {
    const stale = cachedFeed(key, STALE_TTL_MS);
    if (stale) return stale;
    console.warn(`[reddit] r/${subreddit} is cooling down after rate limiting`);
    return null;
  }

  const existing = inFlight.get(key);
  if (existing) return existing;

  const request = (async () => {
    try {
      for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
        try {
          const res = await fetch(url, {
            headers: bearer ? { "User-Agent": UA, Authorization: `Bearer ${bearer}` } : { "User-Agent": UA },
            // The in-process cache above handles reuse; Next's fetch cache would key on the URL and share across tokens.
            cache: "no-store",
            signal: AbortSignal.timeout(6000),
          });

          if (res.ok) {
            const xml = await res.text();
            feedCache.set(key, { xml, fetchedAt: Date.now() });
            cooldowns.delete(key);
            return xml;
          }

          if (res.status === 401) token = null; // expired or revoked; the next call fetches a new one
          const retryable = res.status === 408 || res.status === 429 || res.status >= 500;
          if (!retryable) {
            console.error(`[reddit] r/${subreddit} failed: Reddit responded ${res.status}`);
            break;
          }
          if (attempt === MAX_ATTEMPTS - 1) {
            console.error(`[reddit] r/${subreddit} failed: Reddit responded ${res.status}`);
            break;
          }

          const retryAfter = retryAfterMs(res.headers.get("retry-after"));
          const wait = retryDelay(attempt, retryAfter);
          cooldowns.set(key, Date.now() + wait);
          if (wait > MAX_RETRY_WAIT_MS) {
            console.warn(`[reddit] r/${subreddit} rate limited; retrying after cooldown`);
            break;
          }
          await sleep(wait);
        } catch (err) {
          if (attempt === MAX_ATTEMPTS - 1) {
            console.error(`[reddit] r/${subreddit} failed:`, err);
            break;
          }
          await sleep(retryDelay(attempt, null));
        }
      }
    } finally {
      inFlight.delete(key);
    }

    return cachedFeed(key, STALE_TTL_MS);
  })();

  inFlight.set(key, request);
  return request;
}

/** Parses a Reddit Atom feed into posts. Exported for the self-check. */
export function parseFeed(xml: string, sourceId: string, marketId: string): SourcePost[] {
  return [...xml.matchAll(/<entry>([\s\S]*?)<\/entry>/g)].slice(0, PER_SUB).map(([, e]) => {
    const title = plain(tag(e, "title"));
    // The content is the post body wrapped in Reddit's link boilerplate; keep a short excerpt.
    const body = plain(tag(e, "content")).replace(/submitted by \/u\/\S+.*$/, "").trim();
    return {
      sourceId,
      author: decode(tag(tag(e, "author"), "name")).replace(/^\/u\//, "u/"),
      text: body && body !== title ? `${title} — ${body.slice(0, 220)}${body.length > 220 ? "…" : ""}` : title,
      // Neutral until labelStances (lib/llm.ts) classifies the post.
      stance: "neutral",
      marketIds: [marketId],
      ago: ago(tag(e, "published") || tag(e, "updated")),
      engagement: "via Reddit",
    };
  });
}

interface Listing {
  data?: { children?: { data: { title?: string; selftext?: string; author?: string; created_utc?: number } }[] };
}

/** Parses an oauth.reddit.com search listing (JSON) into posts. Exported for the self-check. */
export function parseListing(json: string, sourceId: string, marketId: string): SourcePost[] {
  const listing = JSON.parse(json) as Listing;
  return (listing.data?.children ?? []).slice(0, PER_SUB).map(({ data: d }) => {
    const title = decode(d.title ?? "").trim();
    const body = decode(d.selftext ?? "").replace(/\s+/g, " ").trim();
    return {
      sourceId,
      author: `u/${d.author ?? "[deleted]"}`,
      text: body && body !== title ? `${title} — ${body.slice(0, 220)}${body.length > 220 ? "…" : ""}` : title,
      stance: "neutral",
      marketIds: [marketId],
      ago: d.created_utc ? ago(new Date(d.created_utc * 1000).toISOString()) : "recently",
      engagement: "via Reddit",
    };
  });
}

/** Recent posts about this market from the subreddits the user follows. */
export async function redditPosts(market: Market, follows: FollowedSource[]): Promise<SourcePost[]> {
  const q = searchTerms(market.question);
  if (!q) return [];
  const subs = follows.filter((f) => f.platform === "reddit").slice(0, MAX_SUBS);
  const bearer = await accessToken();
  const posts: SourcePost[] = [];
  // Keep requests sequential; the cache and in-flight map handle repeated calls.
  for (const f of subs) {
    const sub = f.handle.replace(/^r\//, "");
    if (!/^[A-Za-z0-9_]{2,21}$/.test(sub)) continue;
    const params = `q=${encodeURIComponent(q)}&restrict_sr=1&sort=new&t=month`;
    const key = `${bearer ? "oauth" : "rss"}:${cacheKey(sub, q)}`;
    const url = bearer
      ? `https://oauth.reddit.com/r/${sub}/search?${params}&limit=${PER_SUB}&raw_json=1`
      : `https://www.reddit.com/r/${sub}/search.rss?${params}`;
    const body = await fetchFeed(url, key, sub, bearer);
    if (!body) continue;
    try {
      posts.push(...(bearer ? parseListing(body, f.id, market.id) : parseFeed(body, f.id, market.id)));
    } catch (err) {
      console.error(`[reddit] r/${sub} returned an unreadable response:`, err);
    }
  }
  return posts;
}
