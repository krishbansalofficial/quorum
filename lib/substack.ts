import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { ago, keywordScore, plain } from "./reddit";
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

const MAX_REDIRECTS = 3;

/** Loopback, private, link-local, CGNAT, unique-local, multicast and unspecified addresses. Exported for testing. */
export function isPrivateAddress(ip: string): boolean {
  if (isIP(ip) === 6) {
    const v = ip.toLowerCase();
    const mapped = v.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return isPrivateAddress(mapped[1]);
    return v === "::" || v === "::1" || /^f[cd]/.test(v) || /^fe[89ab]/.test(v) || /^ff/.test(v);
  }
  if (isIP(ip) !== 4) return true; // not an address we understand: refuse
  const [a, b] = ip.split(".").map(Number);
  return (
    a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)
  );
}

/**
 * The user picks which hosts the server fetches, so each hop must be https on the default port,
 * a newsletter-shaped host name, and resolve only to public addresses.
 * ponytail: checks DNS, then fetch resolves again, so a DNS-rebinding host could still slip through
 * between the two. Upgrade: pin the vetted IP with an undici Agent `connect.lookup`.
 */
async function assertPublic(url: URL): Promise<void> {
  if (url.protocol !== "https:" || url.port !== "" || url.username || url.password) throw new Error(`refused ${url.origin}`);
  if (!SUBSTACK_HOST.test(url.hostname)) throw new Error(`refused host ${url.hostname}`);
  const addrs = await lookup(url.hostname, { all: true });
  if (!addrs.length || addrs.some((a) => isPrivateAddress(a.address))) throw new Error(`refused ${url.hostname}: private address`);
}

/** Fetches a newsletter's /feed, following redirects by hand so every hop is checked. Exported for testing. */
export async function fetchFeed(host: string): Promise<string | null> {
  const hit = feedCache.get(host);
  if (hit && Date.now() - hit.fetchedAt < CACHE_TTL_MS) return hit.xml;
  try {
    let url = new URL(`https://${host}/feed`);
    let res: Response;
    for (let hop = 0; ; hop++) {
      await assertPublic(url);
      res = await fetch(url, {
        headers: { "User-Agent": UA },
        cache: "no-store",
        redirect: "manual",
        signal: AbortSignal.timeout(8000),
      });
      const location = res.headers.get("location");
      if (res.status < 300 || res.status >= 400 || !location) break;
      if (hop >= MAX_REDIRECTS) throw new Error("too many redirects");
      url = new URL(location, url);
      // Some newsletters redirect to http (natesilver.net does). Upgrade it; the next hop is checked as usual.
      if (url.protocol === "http:" && url.port === "") url.protocol = "https:";
    }
    if (!res.ok) throw new Error(`responded ${res.status}`);
    const xml = await res.text();
    feedCache.set(host, { xml, fetchedAt: Date.now() });
    return xml;
  } catch (err) {
    console.error(`[substack] ${host} failed:`, err);
    return hit?.xml ?? null; // a stale copy beats nothing
  }
}

/** The market's posts from one feed: recent, matching the question's keywords, best matches first. Exported for testing. */
export function matchFeed(xml: string, host: string, market: Market): SourcePost[] {
  const score = keywordScore(market.question);
  const newsletter = plain(tag(xml.split("<item>")[0], "title"));
  const cutoff = Date.now() - MAX_AGE_DAYS * 86400000;
  const matches: { post: SourcePost; score: number }[] = [];
  for (const [, item] of xml.matchAll(/<item>([\s\S]*?)<\/item>/g)) {
    const published = tag(item, "pubDate");
    if (new Date(published).getTime() < cutoff) continue;
    const title = plain(tag(item, "title"));
    const subtitle = plain(tag(item, "description"));
    const body = plain(tag(item, "content:encoded")).slice(0, 4000);
    const s = score(`${title} ${subtitle} ${body}`);
    if (!s) continue;
    const excerpt = subtitle || body;
    matches.push({
      score: s,
      post: {
        sourceId: `substack:${host}`,
        author: plain(tag(item, "dc:creator")) || newsletter || host,
        text: excerpt ? `${title} — ${excerpt.slice(0, 260)}${excerpt.length > 260 ? "…" : ""}` : title,
        stance: "neutral",
        marketIds: [market.id],
        ago: ago(new Date(published).toISOString()),
        engagement: newsletter ? `via ${newsletter}` : "via Substack",
      },
    });
  }
  // Stable sort: among equal matches the feed's newest-first order is kept.
  return matches.sort((a, b) => b.score - a.score).slice(0, PER_SOURCE).map((m) => m.post);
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

/** The newsletter's latest post, for the Following page preview. Null if the feed can't be read. */
export async function latestSubstackPost(host: string): Promise<{ title: string; ago: string } | null> {
  if (!SUBSTACK_HOST.test(host)) return null;
  const xml = await fetchFeed(host);
  if (!xml) return null;
  const item = xml.match(/<item>([\s\S]*?)<\/item>/)?.[1];
  if (!item) return { title: "No recent posts", ago: "" };
  const published = new Date(tag(item, "pubDate"));
  return {
    title: plain(tag(item, "title")) || "Untitled post",
    ago: Number.isNaN(published.getTime()) ? "" : ago(published.toISOString()),
  };
}
