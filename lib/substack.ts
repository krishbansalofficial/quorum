import { ago, plain, searchTerms } from "./reddit";
import { SUBSTACK_HOST } from "./sources";
import type { FollowedSource, Market, SourcePost } from "./types";

/**
 * Real Substack posts for Scout. Every Substack newsletter (custom domain or *.substack.com)
 * serves a public RSS feed at /feed with its ~20 latest posts, so no key is needed.
 * There is no search, so posts are matched to a market by the question's keywords.
 * Stance is labelled afterwards by labelStances in lib/llm.ts.
 */

const MAX_SOURCES = 4;
const PER_SOURCE = 3;
const MAX_AGE_DAYS = 45;
const CACHE_TTL_MS = 30 * 60 * 1000;
const UA = "web:market-consensus:v0.1 (class project)";

// Feeds carry full post bodies and can exceed Next's 2 MB fetch cache, so cache in-process instead.
const feedCache = new Map<string, { xml: string; fetchedAt: number }>();

const tag = (xml: string, name: string) =>
  xml.match(new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`))?.[1]?.replace(/^\s*<!\[CDATA\[|\]\]>\s*$/g, "") ?? "";

async function fetchFeed(host: string): Promise<string | null> {
  const hit = feedCache.get(host);
  if (hit && Date.now() - hit.fetchedAt < CACHE_TTL_MS) return hit.xml;
  try {
    const res = await fetch(`https://${host}/feed`, {
      headers: { "User-Agent": UA },
      cache: "no-store",
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) throw new Error(`responded ${res.status}`);
    const xml = await res.text();
    feedCache.set(host, { xml, fetchedAt: Date.now() });
    return xml;
  } catch (err) {
    console.error(`[substack] ${host} failed:`, err);
    return hit?.xml ?? null; // a stale copy beats nothing
  }
}

/** The market's posts from one feed: recent, and mentioning enough of the question's keywords. Exported for testing. */
export function matchFeed(xml: string, host: string, market: Market): SourcePost[] {
  const terms = searchTerms(market.question, 6).split(" ").filter(Boolean);
  if (!terms.length) return [];
  const need = Math.min(2, terms.length);
  const newsletter = plain(tag(xml.split("<item>")[0], "title"));
  const cutoff = Date.now() - MAX_AGE_DAYS * 86400000;
  const posts: SourcePost[] = [];
  for (const [, item] of xml.matchAll(/<item>([\s\S]*?)<\/item>/g)) {
    const published = tag(item, "pubDate");
    if (new Date(published).getTime() < cutoff) continue;
    const title = plain(tag(item, "title"));
    const subtitle = plain(tag(item, "description"));
    const body = plain(tag(item, "content:encoded")).slice(0, 4000);
    const haystack = `${title} ${subtitle} ${body}`.toLowerCase();
    if (terms.filter((t) => new RegExp(`\\b${t}`).test(haystack)).length < need) continue;
    const excerpt = subtitle || body;
    posts.push({
      sourceId: `substack:${host}`,
      author: plain(tag(item, "dc:creator")) || newsletter || host,
      text: excerpt ? `${title} — ${excerpt.slice(0, 260)}${excerpt.length > 260 ? "…" : ""}` : title,
      stance: "neutral",
      marketIds: [market.id],
      ago: ago(new Date(published).toISOString()),
      engagement: newsletter ? `via ${newsletter}` : "via Substack",
    });
    if (posts.length >= PER_SOURCE) break;
  }
  return posts;
}

/** Recent posts about this market from the Substack newsletters the user follows. */
export async function substackPosts(market: Market, follows: FollowedSource[]): Promise<SourcePost[]> {
  const hosts = follows
    .filter((f) => f.platform === "substack" && SUBSTACK_HOST.test(f.handle))
    .slice(0, MAX_SOURCES)
    .map((f) => f.handle);
  const feeds = await Promise.all(hosts.map(fetchFeed));
  return feeds.flatMap((xml, i) => (xml ? matchFeed(xml, hosts[i], market) : []));
}
