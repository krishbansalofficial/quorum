import { searchMarkets } from "@/lib/providers";

/** GET /api/search?q=fed — live markets on Polymarket and Kalshi, including ones not in the feed. */
export async function GET(req: Request) {
  const q = new URL(req.url).searchParams.get("q") ?? "";
  return Response.json({ hits: await searchMarkets(q) });
}
