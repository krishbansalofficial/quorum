import type { FollowedSource, Market, SourcePost, SourcePlatform } from "./types";

/** A newsletter host such as natesilver.net or tellingthefuture.substack.com. Never an IP or localhost. */
export const SUBSTACK_HOST = /^(?!localhost\b)[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$/;

// DEMO DATA — sample sources for the "Following" (Pro) feature.
// Subreddit posts are illustrative and attributed to fictional usernames.
// Live markets read real posts instead (lib/reddit.ts, lib/substack.ts).

export const SUGGESTED_SOURCES: (FollowedSource & { blurb: string })[] = [
  { id: "reddit:r/Economics", platform: "reddit", handle: "r/Economics", blurb: "Macro, rates and jobs data" },
  { id: "reddit:r/fivethirtyeight", platform: "reddit", handle: "r/fivethirtyeight", blurb: "Polling and election modelling" },
  { id: "reddit:r/geopolitics", platform: "reddit", handle: "r/geopolitics", blurb: "Foreign policy and conflicts" },
  { id: "reddit:r/climate", platform: "reddit", handle: "r/climate", blurb: "Climate science and records" },
  { id: "reddit:r/GamingLeaksAndRumours", platform: "reddit", handle: "r/GamingLeaksAndRumours", blurb: "Release dates and leaks" },
  { id: "substack:natesilver.net", platform: "substack", handle: "natesilver.net", blurb: "Silver Bulletin: Nate Silver on elections and odds" },
  { id: "substack:www.gelliottmorris.com", platform: "substack", handle: "www.gelliottmorris.com", blurb: "Strength In Numbers: polling and public opinion" },
  { id: "substack:tellingthefuture.substack.com", platform: "substack", handle: "tellingthefuture.substack.com", blurb: "Telling the Future: a superforecaster's calls" },
  { id: "substack:www.noahpinion.blog", platform: "substack", handle: "www.noahpinion.blog", blurb: "Noahpinion: economics and policy" },
  { id: "substack:news.polymarket.com", platform: "substack", handle: "news.polymarket.com", blurb: "The Oracle: Polymarket's own newsletter" },
];

export const SAMPLE_POSTS: SourcePost[] = [
  // Fed
  { sourceId: "reddit:r/Economics", author: "u/yieldcurious", text: "Core services ex-housing finally rolled over. If November CPI is anything like September, December is basically locked.", stance: "yes", marketIds: ["fed-december-cut"], ago: "3h", engagement: "1.2k upvotes" },
  { sourceId: "reddit:r/Economics", author: "u/hawkish_hal", text: "Everyone ignoring that wage growth re-accelerated last month. One hot print and this is a January story.", stance: "no", marketIds: ["fed-december-cut"], ago: "1d", engagement: "410 upvotes" },
  // House
  { sourceId: "reddit:r/fivethirtyeight", author: "u/marginoferror", text: "Generic ballot tightening is real but the district-level polling still has Dems ahead in most of the toss-ups.", stance: "yes", marketIds: ["house-2026"], ago: "2h", engagement: "960 upvotes" },
  { sourceId: "reddit:r/fivethirtyeight", author: "u/crosstabs4ever", text: "Midterm fundamentals haven't changed. Out-party enthusiasm edge is still there in every likely-voter screen.", stance: "yes", marketIds: ["house-2026"], ago: "1d", engagement: "530 upvotes" },
  // Ceasefire
  { sourceId: "reddit:r/geopolitics", author: "u/steppe_strategist", text: "Every 'ceasefire imminent' headline this year has been a trial balloon. Nothing structural has changed on either side.", stance: "no", marketIds: ["ru-ua-ceasefire"], ago: "4h", engagement: "780 upvotes" },
  { sourceId: "reddit:r/geopolitics", author: "u/black_sea_watch", text: "Energy-infrastructure truce looks plausible this winter. A full 30-day general ceasefire? Much harder.", stance: "no", marketIds: ["ru-ua-ceasefire"], ago: "9h", engagement: "350 upvotes" },
  // Climate
  { sourceId: "reddit:r/climate", author: "u/anomaly_tracker", text: "September anomaly came in second-warmest on record. With El Niño building, Q4 should push 2026 over the line.", stance: "yes", marketIds: ["hottest-year-2026"], ago: "7h", engagement: "1.5k upvotes" },
  // GTA
  { sourceId: "reddit:r/GamingLeaksAndRumours", author: "u/gold_master_guy", text: "Multiple retailers just moved from 'TBA' to firm Nov 19 shelf dates. That usually means discs are being pressed.", stance: "yes", marketIds: ["gta6-on-time"], ago: "2h", engagement: "4.8k upvotes" },
  { sourceId: "reddit:r/GamingLeaksAndRumours", author: "u/patchnotes", text: "Day-one patch rumours are normal and not a delay signal. Date looks locked.", stance: "yes", marketIds: ["gta6-on-time"], ago: "12h", engagement: "2.2k upvotes" },
];

export function parseHandle(raw: string): FollowedSource | null {
  const s = raw.trim();
  if (!s) return null;
  let platform: SourcePlatform;
  let handle: string;
  const reddit = s.match(/^(?:https?:\/\/(?:www\.)?reddit\.com\/)?\/?r\/([A-Za-z0-9_]{2,21})\/?$/i);
  // A newsletter host or URL: natesilver.net, name.substack.com/p/...
  const host = s.match(/^(?:https?:\/\/)?([^/\s?#]+)/i)?.[1]?.toLowerCase().replace(/\.$/, "");
  if (reddit) {
    platform = "reddit";
    handle = `r/${reddit[1]}`;
  } else if (host && host.includes(".") && !/^(www\.)?(x|twitter|reddit)\.com$/.test(host) && SUBSTACK_HOST.test(host)) {
    platform = "substack";
    handle = host;
  } else {
    return null;
  }
  return { id: `${platform}:${handle}`, platform, handle };
}

const norm = (id: string) => id.toLowerCase();

/** Posts from the user's followed sources that are relevant to a market. */
export function postsForMarket(market: Market, follows: FollowedSource[]): SourcePost[] {
  const followed = new Set(follows.map((f) => norm(f.id)));
  return SAMPLE_POSTS.filter((p) => followed.has(norm(p.sourceId)) && p.marketIds.includes(market.id));
}

/** Everything the user's followed sources posted (for the Following feed). */
export function postsForFollows(follows: FollowedSource[]): SourcePost[] {
  const followed = new Set(follows.map((f) => norm(f.id)));
  return SAMPLE_POSTS.filter((p) => followed.has(norm(p.sourceId)));
}
