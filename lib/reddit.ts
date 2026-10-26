import type { FollowedSource, Market, SourcePost } from "./types";

/**
 * Real Reddit posts for Scout, from each followed subreddit's search RSS feed.
 * The JSON API answers 403 without OAuth, but the RSS feed is public and keyless.
 * It rate-limits hard (429 after a few calls), so results are cached for 15 minutes
 * and every failure just means fewer posts.
 */

const MAX_SUBS = 3;
const PER_SUB = 4;
const UA = "web:market-consensus:v0.1 (class project)";

const STOP = new Set(
  "will the a an of in on at by to for be is are was before after than this that with from and or not who what which when how does do did its it end 2025 2026 2027 2028 2029 2030 yes no".split(" "),
);

/** The question's distinctive words. Reddit search ANDs its terms, so keep it to three. */
export function searchTerms(question: string): string {
  return question
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length > 2 && !STOP.has(w))
    .slice(0, 3)
    .join(" ");
}

const tag = (xml: string, name: string) => xml.match(new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`))?.[1] ?? "";
const decode = (s: string) =>
  s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&");
const plain = (html: string) => decode(decode(html).replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();

function ago(iso: string): string {
  const hours = (Date.now() - new Date(iso).getTime()) / 3.6e6;
  if (!Number.isFinite(hours)) return "recently";
  return hours < 1 ? "just now" : hours < 48 ? `${Math.round(hours)}h` : `${Math.round(hours / 24)}d`;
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
  // Sequential on purpose: parallel requests trip Reddit's rate limit sooner.
  for (const f of subs) {
    const sub = f.handle.replace(/^r\//, "");
    if (!/^[A-Za-z0-9_]{2,21}$/.test(sub)) continue;
    try {
      const url = `https://www.reddit.com/r/${sub}/search.rss?q=${encodeURIComponent(q)}&restrict_sr=1&sort=new&t=month`;
      const res = await fetch(url, { headers: { "User-Agent": UA }, next: { revalidate: 900 }, signal: AbortSignal.timeout(6000) });
      if (!res.ok) throw new Error(`Reddit responded ${res.status}`);
      posts.push(...parseFeed(await res.text(), f.id, market.id));
    } catch (err) {
      console.error(`[reddit] r/${sub} failed:`, err);
    }
  }
  return posts;
}
