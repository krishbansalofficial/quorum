import type { FollowedSource, Market, SourcePost } from "./types";

/**
 * Real Reddit posts for Scout, from each followed subreddit's search RSS feed.
 * The JSON API answers 403 without OAuth, but the RSS feed is public and keyless.
 * It rate-limits hard (429 after a few calls), so results are cached in-process,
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

const feedCache = new Map<string, FeedCacheEntry>();
const inFlight = new Map<string, Promise<string | null>>();
const cooldowns = new Map<string, number>();

const STOP = new Set(
  "will the a an of in on at by to for be is are was before after than this that with from and or not who what which when how does do did its it end 2025 2026 2027 2028 2029 2030 yes no".split(" "),
);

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

async function fetchFeed(url: string, key: string, subreddit: string): Promise<string | null> {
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
            headers: { "User-Agent": UA },
            next: { revalidate: 900 },
            signal: AbortSignal.timeout(6000),
          });

          if (res.ok) {
            const xml = await res.text();
            feedCache.set(key, { xml, fetchedAt: Date.now() });
            cooldowns.delete(key);
            return xml;
          }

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
      // ponytail: stance unknown without a classifier, so Scout treats real posts as neutral. Upgrade: an LLM stance pass.
      stance: "neutral",
      marketIds: [marketId],
      ago: ago(tag(e, "published") || tag(e, "updated")),
      engagement: "via Reddit",
    };
  });
}

/** Recent posts about this market from the subreddits the user follows. */
export async function redditPosts(market: Market, follows: FollowedSource[]): Promise<SourcePost[]> {
  const q = searchTerms(market.question);
  if (!q) return [];
  const subs = follows.filter((f) => f.platform === "reddit").slice(0, MAX_SUBS);
  const posts: SourcePost[] = [];
  // Keep requests sequential; the cache and in-flight map handle repeated calls.
  for (const f of subs) {
    const sub = f.handle.replace(/^r\//, "");
    if (!/^[A-Za-z0-9_]{2,21}$/.test(sub)) continue;
    const key = cacheKey(sub, q);
    const url = `https://www.reddit.com/r/${sub}/search.rss?q=${encodeURIComponent(q)}&restrict_sr=1&sort=new&t=month`;
    const xml = await fetchFeed(url, key, sub);
    if (xml) posts.push(...parseFeed(xml, f.id, market.id));
  }
  return posts;
}
