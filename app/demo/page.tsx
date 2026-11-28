import { MarketFeed } from "@/components/MarketFeed";
import { baselineConsensus } from "@/lib/engine";
import { listDemoMarkets } from "@/lib/providers";

/**
 * Practice markets: scripted debates that need no API key, database or live data.
 * Not linked from the navigation; it's the fallback for presentations and offline development.
 */
export default function DemoMarkets() {
  const markets = listDemoMarkets().map((m) => ({ ...m, consensus: baselineConsensus(m) }));
  return (
    <div style={{ paddingTop: 44 }}>
      <div className="eyebrow">Practice markets</div>
      <h1 style={{ fontSize: "clamp(36px, 5vw, 56px)", marginTop: 10 }}>Scripted debates</h1>
      <p className="lede" style={{ marginBottom: 26 }}>
        These questions are illustrative, and the agents&apos; arguments are pre-written. They run the same rounds, revision
        rule and weighting as live markets, but without calling the AI or fetching live data, so they always work. Scout
        uses sample posts from fictional users here. Nothing on this page is logged to calibration.
      </p>
      <MarketFeed markets={markets} />
    </div>
  );
}
