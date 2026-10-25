import { baselineConsensus } from "@/lib/engine";
import { listMarkets } from "@/lib/providers";

/** GET /api/markets — live Polymarket feed plus demo markets, each with its baseline committee call. */
export async function GET() {
  const markets = await listMarkets();
  return Response.json(markets.map((m) => ({ ...m, consensus: baselineConsensus(m) })));
}
