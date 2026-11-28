import { ago, keywordScore, plain } from "./reddit";
import { BLUESKY_HANDLE } from "./sources";
import type { FollowedSource, Market, SourcePost } from "./types";

/**
 * Real Bluesky posts for Scout. Bluesky's public AppView serves any account's recent posts without
 * a key (keyword search needs a login, so we read the accounts the user follows instead).
 * The host is fixed, so the user's handle only ever becomes a query parameter. Posts are matched to a
 * market by the question's keywords, like Substack; stance is labelled by labelStances in lib/llm.ts.
 */

const API = "https://public.api.bsky.app/xrpc/app.bsky.feed.getAuthorFeed";
const MAX_SOURCES = 6;
const PER_SOURCE = 3;
const MAX_AGE_DAYS = 21; // accounts post often, so a shorter window than newsletters
const PAGES = 2;
const CACHE_TTL_MS = 15 * 60 * 1000;

interface FeedItem {
  reason?: unknown; // set on reposts
  post: {
    uri: string;
    author: { handle: string; displayName?: string };
    record: { text?: string; createdAt?: string };
    embed?: { external?: { title?: string; description?: string } };
    likeCount?: number;
  };
}

const feedCache = new Map<string, { items: FeedItem[]; fetchedAt: number }>();

async function fetchFeed(handle: string): Promise<FeedItem[] | null> {
  const hit = feedCache.get(handle);
  if (hit && Date.now() - hit.fetchedAt < CACHE_TTL_MS) return hit.items;
  try {
    // News accounts post 100+ times a day, so one page covers only hours; two pages reach further back.
    const feed: FeedItem[] = [];
    let cursor = "";
    for (let page = 0; page < PAGES; page++) {
      const res = await fetch(`${API}?actor=${encodeURIComponent(handle)}&limit=100&filter=posts_no_replies${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`, {
        cache: "no-store",
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) throw new Error(`responded ${res.status}`);
      const body = (await res.json()) as { feed?: FeedItem[]; cursor?: string };
      feed.push(...(body.feed ?? []));
      if (!body.cursor) break;
      cursor = body.cursor;
    }
    const items = feed.filter((f) => !f.reason && f.post.author.handle.toLowerCase() === handle);
    feedCache.set(handle, { items, fetchedAt: Date.now() });
    return items;
  } catch (err) {
    console.error(`[bluesky] ${handle} failed:`, err);
    return hit?.items ?? null; // a stale copy beats nothing
  }
}

/**
 * The post's own words plus any link card, which is often where a news account puts the substance.
 * News accounts usually paste the card's headline into the post, so card text already in it is skipped.
 */
function postText(p: FeedItem["post"]): string {
  const parts: string[] = [];
  for (const raw of [p.record.text, p.embed?.external?.title, p.embed?.external?.description]) {
    const part = plain(raw ?? ""); // link cards can carry HTML and entities
    const key = part.toLowerCase().slice(0, 60);
    if (part && !parts.some((seen) => seen.toLowerCase().includes(key))) parts.push(part);
  }
  return parts.join(" — ");
}

const toPost = (f: FeedItem, handle: string, marketId: string): SourcePost => {
  const text = postText(f.post);
  return {
    sourceId: `bluesky:${handle}`,
    author: f.post.author.displayName || `@${handle}`,
    text: text.length > 300 ? `${text.slice(0, 300)}…` : text,
    stance: "neutral",
    marketIds: [marketId],
    ago: ago(f.post.record.createdAt ?? ""),
    engagement: `@${handle}${f.post.likeCount ? ` · ${f.post.likeCount.toLocaleString("en-US")} likes` : ""}`,
  };
};

/** The market's posts from one account: recent, matching the question's keywords, best matches first. Exported for testing. */
export function matchFeed(items: FeedItem[], handle: string, market: Market): SourcePost[] {
  const score = keywordScore(market.question);
  const cutoff = Date.now() - MAX_AGE_DAYS * 86400000;
  return items
    .filter((f) => new Date(f.post.record.createdAt ?? 0).getTime() >= cutoff)
    .map((f) => ({ f, s: score(postText(f.post)) }))
    .filter(({ s }) => s > 0)
    .sort((a, b) => b.s - a.s) // stable: equal matches stay newest first
    .slice(0, PER_SOURCE)
    .map(({ f }) => toPost(f, handle, market.id));
}

const followedHandles = (follows: FollowedSource[]) =>
  follows
    .filter((f) => f.platform === "bluesky" && BLUESKY_HANDLE.test(f.handle))
    .slice(0, MAX_SOURCES)
    .map((f) => f.handle);

/** Recent posts about this market from the Bluesky accounts the user follows. */
export async function blueskyPosts(market: Market, follows: FollowedSource[]): Promise<SourcePost[]> {
  const handles = followedHandles(follows);
  const feeds = await Promise.all(handles.map(fetchFeed));
  return feeds.flatMap((items, i) => (items ? matchFeed(items, handles[i], market) : []));
}

/** The account's latest post, for the Following page preview. Null if the account can't be read. */
export async function latestBlueskyPost(handle: string): Promise<{ title: string; ago: string } | null> {
  if (!BLUESKY_HANDLE.test(handle)) return null;
  const items = await fetchFeed(handle);
  const first = items?.[0];
  if (!first) return items ? { title: "No recent posts", ago: "" } : null;
  const text = postText(first.post);
  return { title: text.length > 140 ? `${text.slice(0, 140)}…` : text, ago: ago(first.post.record.createdAt ?? "") };
}
