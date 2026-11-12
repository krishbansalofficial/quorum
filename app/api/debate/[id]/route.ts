import { buildDebate, scriptToEvents } from "@/lib/engine";
import { recordCall } from "@/lib/calibration";
import { model, withLiveTakes, withStances } from "@/lib/llm";
import { loadMarket } from "@/lib/providers";
import { redditPosts } from "@/lib/reddit";
import type { FollowedSource } from "@/lib/types";

export const dynamic = "force-dynamic";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * POST /api/debate/:marketId  { follows: FollowedSource[], pro: boolean }
 * Streams the committee debate as Server-Sent Events.
 */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const market = await loadMarket(id);
  if (!market) return new Response("Market not found", { status: 404 });

  const body = (await req.json().catch(() => ({}))) as { follows?: FollowedSource[]; pro?: boolean };
  const delay = Number(process.env.MOCK_STREAM_DELAY_MS ?? 18);
  const encoder = new TextEncoder();

  const stream = new ReadableStream({
    async start(controller) {
      const send = (e: unknown) => controller.enqueue(encoder.encode(`data: ${JSON.stringify(e)}\n\n`));
      try {
        const follows = body.follows ?? [];
        const pro = !!body.pro;
        // Live markets have no demo posts, so Scout reads the followed subreddits instead.
        const [live, rawPosts] = await Promise.all([
          withLiveTakes(market),
          market.live && pro ? redditPosts(market, follows) : Promise.resolve(undefined),
        ]);
        // Scout's posts get a stance (yes / no / neutral) before the debate reads them.
        const posts = rawPosts ? await withStances(live, rawPosts) : undefined;
        const script = buildDebate(live, { follows, pro, posts });
        // Calibration logging is a side effect: a missing or down database must not sink a paid debate.
        if (market.live) await recordCall(live, script.consensus, model).catch((err) => console.error("[calibration] call not recorded:", err));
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
