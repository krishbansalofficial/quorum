/**
 * Data-provider adapters (roadmap). The demo uses curated data in lib/markets.ts
 * and lib/sources.ts. These are the integration points for live data:
 *
 *  - Polymarket: public Gamma API (https://gamma-api.polymarket.com/markets) for
 *    questions, prices and volume; CLOB API for order-book depth (Quant agent).
 *  - Kalshi: public trade API v2 (/markets, /markets/{ticker}/orderbook).
 *  - Reddit (Following, Pro): https://www.reddit.com/r/{sub}/new.json — free,
 *    rate-limited; requires a descriptive User-Agent and OAuth for volume.
 *  - X (Following, Pro): X API v2 user timeline endpoint. Paid tiers only,
 *    which is part of why Following is a Pro feature.
 *  - News (Mara): any news search API, filtered by market keywords.
 */
export interface MarketProvider {
  listMarkets(): Promise<unknown[]>;
}

export interface SourceProvider {
  recentPosts(handle: string, keywords: string[]): Promise<{ author: string; text: string; url: string }[]>;
}
