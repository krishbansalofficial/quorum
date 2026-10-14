import { baselineConsensus } from "@/lib/engine";
import { MARKETS } from "@/lib/markets";

/** GET /api/markets — feed of markets with the baseline committee call. */
export async function GET() {
  return Response.json(MARKETS.map((m) => ({ ...m, consensus: baselineConsensus(m) })));
}
