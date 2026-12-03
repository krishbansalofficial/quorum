import type { FollowedSource, Market, SourcePost, SourcePlatform } from "./types";

/** A newsletter host such as natesilver.net or tellingthefuture.substack.com. Never an IP or localhost. */
export const SUBSTACK_HOST = /^(?!localhost\b)[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$/;

/** A Bluesky handle: a domain name, e.g. karlwhelan.bsky.social or apnews.com. */
export const BLUESKY_HANDLE = /^[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$/;

export type SourceTopic = "Elections & politics" | "Economy & markets" | "World" | "Forecasting";

/**
 * Suggested follows, grouped by topic on the Following page. All are real, public and active
 * (checked Nov 2026). Reddit suggestions are hidden unless Reddit is configured (lib/reddit.ts).
 */
export const SUGGESTED_SOURCES: (FollowedSource & { blurb: string; topic: SourceTopic })[] = [
  { id: "substack:natesilver.net", platform: "substack", handle: "natesilver.net", topic: "Elections & politics", blurb: "Silver Bulletin: Nate Silver on elections and odds" },
  { id: "substack:www.gelliottmorris.com", platform: "substack", handle: "www.gelliottmorris.com", topic: "Elections & politics", blurb: "Strength In Numbers: polling and public opinion" },
  { id: "substack:www.slowboring.com", platform: "substack", handle: "www.slowboring.com", topic: "Elections & politics", blurb: "Slow Boring: Matt Yglesias on politics and policy" },
  { id: "bluesky:gelliottmorris.com", platform: "bluesky", handle: "gelliottmorris.com", topic: "Elections & politics", blurb: "G. Elliott Morris: daily polling takes" },
  { id: "reddit:r/fivethirtyeight", platform: "reddit", handle: "r/fivethirtyeight", topic: "Elections & politics", blurb: "Polling and election modelling" },
  { id: "substack:www.noahpinion.blog", platform: "substack", handle: "www.noahpinion.blog", topic: "Economy & markets", blurb: "Noahpinion: economics and policy" },
  { id: "substack:www.apricitas.io", platform: "substack", handle: "www.apricitas.io", topic: "Economy & markets", blurb: "Apricitas Economics: macro data, charted" },
  { id: "bluesky:karlwhelan.bsky.social", platform: "bluesky", handle: "karlwhelan.bsky.social", topic: "Economy & markets", blurb: "Karl Whelan: economist, sceptical of market prices" },
  { id: "reddit:r/Economics", platform: "reddit", handle: "r/Economics", topic: "Economy & markets", blurb: "Macro, rates and jobs data" },
  { id: "bluesky:reuters.com", platform: "bluesky", handle: "reuters.com", topic: "World", blurb: "Reuters: breaking world news" },
  { id: "bluesky:apnews.com", platform: "bluesky", handle: "apnews.com", topic: "World", blurb: "AP: breaking news" },
  { id: "substack:unchartedterritories.tomaspueyo.com", platform: "substack", handle: "unchartedterritories.tomaspueyo.com", topic: "World", blurb: "Uncharted Territories: geopolitics and tech" },
  { id: "reddit:r/geopolitics", platform: "reddit", handle: "r/geopolitics", topic: "World", blurb: "Foreign policy and conflicts" },
  { id: "substack:tellingthefuture.substack.com", platform: "substack", handle: "tellingthefuture.substack.com", topic: "Forecasting", blurb: "Telling the Future: a superforecaster's calls" },
  { id: "bluesky:deneufville.bsky.social", platform: "bluesky", handle: "deneufville.bsky.social", topic: "Forecasting", blurb: "Robert de Neufville: superforecaster" },
  { id: "substack:www.astralcodexten.com", platform: "substack", handle: "www.astralcodexten.com", topic: "Forecasting", blurb: "Astral Codex Ten: forecasting and prediction markets" },
  { id: "substack:news.polymarket.com", platform: "substack", handle: "news.polymarket.com", topic: "Forecasting", blurb: "The Oracle: Polymarket's own newsletter" },
  { id: "substack:news.manifold.markets", platform: "substack", handle: "news.manifold.markets", topic: "Forecasting", blurb: "Above The Fold: what Manifold traders are watching" },
];

/** Encodes a suggested source in a form parseHandle can reliably classify. */
export function sourceInput(source: Pick<FollowedSource, "platform" | "handle">): string {
  return source.platform === "bluesky" ? `@${source.handle}` : source.handle;
}

// DEMO DATA: sample posts for the practice markets at /demo, from fictional users.
export const SAMPLE_POSTS: SourcePost[] = [
  // Fed
  { sourceId: "reddit:r/Economics", author: "u/yieldcurious", text: "Core services ex-housing finally rolled over. If November CPI is anything like September, December is basically locked.", stance: "yes", marketIds: ["fed-december-cut"], ago: "3h", engagement: "1.2k upvotes" },
  { sourceId: "reddit:r/Economics", author: "u/hawkish_hal", text: "Everyone ignoring that wage growth re-accelerated last month. One hot print and this is a January story.", stance: "no", marketIds: ["fed-december-cut"], ago: "1d", engagement: "410 upvotes" },
  // Ceasefire
  { sourceId: "reddit:r/geopolitics", author: "u/steppe_strategist", text: "Every 'ceasefire imminent' headline this year has been a trial balloon. Nothing structural has changed on either side.", stance: "no", marketIds: ["ru-ua-ceasefire"], ago: "4h", engagement: "780 upvotes" },
  { sourceId: "reddit:r/geopolitics", author: "u/black_sea_watch", text: "Energy-infrastructure truce looks plausible this winter. A full 30-day general ceasefire? Much harder.", stance: "no", marketIds: ["ru-ua-ceasefire"], ago: "9h", engagement: "350 upvotes" },
  // Climate
  { sourceId: "reddit:r/climate", author: "u/anomaly_tracker", text: "September anomaly came in second-warmest on record. With El Niño building, Q4 should push 2026 over the line.", stance: "yes", marketIds: ["hottest-year-2026"], ago: "7h", engagement: "1.5k upvotes" },
];

export function parseHandle(raw: string): FollowedSource | null {
  const s = raw.trim();
  if (!s) return null;
  let platform: SourcePlatform;
  let handle: string;
  const reddit = s.match(/^(?:https?:\/\/(?:www\.)?reddit\.com\/)?\/?r\/([A-Za-z0-9_]{2,21})\/?$/i);
  // A Bluesky account: @name.bsky.social, @gelliottmorris.com, or a bsky.app/profile/... link.
  const bluesky = s.match(/^(?:https?:\/\/)?bsky\.app\/profile\/([^/\s?#]+)/i)?.[1] ?? s.match(/^@([^\s/]+)$/)?.[1] ?? s.match(/^([a-z0-9-]+\.bsky\.social)$/i)?.[1];
  // A newsletter host or URL: natesilver.net, name.substack.com/p/...
  const host = s.match(/^(?:https?:\/\/)?([^/\s?#]+)/i)?.[1]?.toLowerCase().replace(/\.$/, "");
  if (reddit) {
    platform = "reddit";
    handle = `r/${reddit[1]}`;
  } else if (bluesky) {
    if (!BLUESKY_HANDLE.test(bluesky.toLowerCase())) return null;
    platform = "bluesky";
    handle = bluesky.toLowerCase();
  } else if (host && host.includes(".") && !/^(www\.)?(x|twitter|reddit)\.com$/.test(host) && SUBSTACK_HOST.test(host)) {
    platform = "substack";
    handle = host;
  } else {
    return null;
  }
  return { id: `${platform}:${handle}`, platform, handle };
}

const norm = (id: string) => id.toLowerCase();

/**
 * Sample posts for a demo market. Demo markets show Scout with these whatever the user follows:
 * they are illustrative (fictional users), and real sources never post about scripted markets.
 */
export function postsForMarket(market: Market): SourcePost[] {
  return SAMPLE_POSTS.filter((p) => p.marketIds.includes(market.id));
}

/** Everything the user's followed sources posted (for the Following feed). */
export function postsForFollows(follows: FollowedSource[]): SourcePost[] {
  const followed = new Set(follows.map((f) => norm(f.id)));
  return SAMPLE_POSTS.filter((p) => followed.has(norm(p.sourceId)));
}
