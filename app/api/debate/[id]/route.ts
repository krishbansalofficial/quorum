import { buildDebate, scriptToEvents } from "@/lib/engine";
import { currentCalibration, recordCall } from "@/lib/calibration";
import { currentUser, getFollows, visitorId } from "@/lib/auth";
import { labelStances, model, provider, withLiveTakes } from "@/lib/llm";
import { loadMarket } from "@/lib/providers";
import { claimDebate, clientIp } from "@/lib/ratelimit";
import { blueskyPosts } from "@/lib/bluesky";
import { redditEnabled, redditPosts } from "@/lib/reddit";
import { substackPosts } from "@/lib/substack";
import type { FollowedSource, Market } from "@/lib/types";

export const dynamic = "force-dynamic";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Real posts from the followed newsletters, Bluesky accounts and (when configured) subreddits, labelled for Scout. */
async function livePosts(market: Market, follows: FollowedSource[]) {
  const [reddit, substack, bluesky] = await Promise.all([
    redditEnabled ? redditPosts(market, follows) : Promise.resolve([]),
    substackPosts(market, follows),
    blueskyPosts(market, follows),
  ]);
  return labelStances(market, [...substack, ...bluesky, ...reddit]);
}

/**
 * POST /api/debate/:marketId
 * Streams the committee debate as Server-Sent Events. Pro and follows come from the session,
 * never the request body, so a caller can neither unlock Scout nor choose which hosts we fetch.
 */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const market = await loadMarket(id);
  if (!market) return new Response("Market not found", { status: 404 });

  const user = await currentUser();
  // Forward tests (scripts/forward-test.mjs) set OFFICIAL_RUNS; never set it on the deployed site.
  const official = !!user?.admin || process.env.OFFICIAL_RUNS === "1";
  // Only live debates spend on the API; demo markets are scripted, so they are never limited.
  if (market.live && provider === "anthropic") {
    const who = official ? ({ kind: "admin" } as const) : user ? ({ kind: "user", id: user.id } as const) : { kind: "visitor" as const, id: await visitorId(), ip: clientIp(req.headers) };
    // Fails closed: if the limit can't be checked, a public link could spend without bound.
    const refused = await claimDebate(who).catch((err) => {
      console.error("[ratelimit] check failed (is scripts/db/schema.sql applied?):", err);
      return { message: "Debates are paused: the rate limit could not be checked.", signup: false };
    });
    // The client offers a sign-up link when signing up would help.
    if (refused) return new Response(refused.message, { status: 429, headers: refused.signup ? { "X-Quorum-Signup": "1" } : {} });
  }
  const pro = !!user?.pro;
  const follows: FollowedSource[] = pro ? await getFollows(user!.id).catch(() => []) : [];
  const delay = Number(process.env.MOCK_STREAM_DELAY_MS ?? 18);
  const encoder = new TextEncoder();

  const stream = new ReadableStream({
    async start(controller) {
      const send = (e: unknown) => controller.enqueue(encoder.encode(`data: ${JSON.stringify(e)}\n\n`));
      try {
        // Live markets have no sample posts, so Scout reads the followed newsletters and accounts instead.
        // Learned weights apply to live markets only: they're learned from live calls, and demo cards show the priors.
        // What the record teaches (weights, the crowd's weight, Glenn's track record) applies to live markets only.
        const calibration = market.live ? await currentCalibration() : undefined;
        const [live, posts] = await Promise.all([
          withLiveTakes(market, calibration?.record ?? null),
          market.live && pro ? livePosts(market, follows) : Promise.resolve(undefined),
        ]);
        const learned = { weights: calibration?.weights, crowdWeight: calibration?.crowdWeight };
        const script = buildDebate(live, { follows, pro, posts, ...learned });
        if (market.live) {
          // Saved for other visitors without Scout: Scout argues from this user's own follows. Rebuilding is free (no LLM).
          const shared = pro ? buildDebate(live, learned) : script;
          // Logging is a side effect: a missing or down database must not sink a paid debate.
          await recordCall(live, script.consensus, model, { userId: user?.id ?? null, official, script: shared }).catch((err) =>
            console.error("[calibration] call not recorded:", err),
          );
        }
        for (const event of scriptToEvents(script)) {
          send(event);
          if (event.type === "delta") await sleep(delay);
          else if (event.type === "message_start") await sleep(delay * 12);
          else if (event.type === "round") await sleep(delay * 20);
        }
      } catch (err) {
        send({ type: "error", message: err instanceof Error ? err.message : "Debate failed" });
      } finally {
        controller.close();
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
    },
  });
}
