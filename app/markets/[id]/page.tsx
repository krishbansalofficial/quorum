import Link from "next/link";
import { notFound } from "next/navigation";
import { Back, Bars, Clock, Down, Minus, Trend, Users } from "@/components/Icons";
import { MarketDetail } from "@/components/MarketDetail";
import { ProbabilityChart } from "@/components/ProbabilityChart";
import { currentCalibration } from "@/lib/calibration";
import { latestDebate, pastRuns } from "@/lib/debates";
import { baselineConsensus } from "@/lib/engine";
import { MARKETS } from "@/lib/markets";
import { loadMarketWithHistory } from "@/lib/providers";

export function generateStaticParams() {
  return MARKETS.map((m) => ({ id: m.id }));
}

export default async function MarketPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const market = await loadMarketWithHistory(id);
  if (!market) notFound();
  const baseline = baselineConsensus(market);
  // The current method's record words the disagreement callout. Computing it cold can take seconds, so the page
  // doesn't wait more than 1.5s: without it the callout simply uses its cautious wording.
  const current = market.live
    ? await Promise.race([
        currentCalibration().then((c) => c.current).catch(() => null),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 1500)),
      ])
    : null;
  // The latest saved debate is the same for every visitor (Scout is never in it), so it's shown before anyone pays for a new one.
  const [saved, runs] = market.live ? await Promise.all([latestDebate(market.id), pastRuns(market.id)]) : [null, []];
  const yes = Math.round(market.marketProb * 100);

  return (
    <div style={{ paddingTop: 28, display: "flex", flexDirection: "column", gap: 24 }}>
      <Link href={market.live ? "/" : "/demo"} className="back-link">
        <Back size={14} /> {market.live ? "All markets" : "Practice markets"}
      </Link>
      <header style={{ display: "flex", flexDirection: "column", gap: 14 }}>
        <div className="meta" style={{ alignItems: "center" }}>
          <span className="chip">{market.category}</span>
          {market.live ? (
            <span className="live"><span className="dot green" /> Live · {market.platform}</span>
          ) : (
            <span className="chip gold">Practice market</span>
          )}
          <span><Clock size={13} /> Resolves {market.resolves}</span>
          <span><Bars size={13} /> {market.volume} traded</span>
          {market.traders !== undefined && <span><Users size={13} /> {market.traders.toLocaleString()} traders</span>}
        </div>
        <h1 className="market-q">{market.question}</h1>
      </header>

      <MarketDetail
        market={market}
        baseline={baseline}
        current={current}
        saved={saved}
        runs={runs}
        crowd={
          <div className="card pad crowd">
            <div className="eyebrow dim">The crowd says</div>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10, marginTop: 12 }}>
              <div className="box yes"><div className="k">Yes</div><div className="v">{yes}%</div></div>
              <div className="box no"><div className="k">No</div><div className="v">{100 - yes}%</div></div>
            </div>
            <p className="muted" style={{ margin: "14px 0 0", fontSize: 14 }}>
              {market.change24h === 0
                ? `No change ${(market.changeLabel ?? "since yesterday").toLowerCase()}.`
                : `${market.change24h > 0 ? "Up" : "Down"} ${Math.abs(market.change24h).toFixed(1)} pts ${(market.changeLabel ?? "since yesterday").toLowerCase()}.`}
              {market.live ? ` Price from ${market.platform}.` : ""}
            </p>
          </div>
        }
        insights={
      <div className="detail-grid">
        {market.history.length > 1 && (
        <div className="card pad">
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", flexWrap: "wrap", gap: 8 }}>
            <div>
              <div className="eyebrow dim">Probability history</div>
              <h3 style={{ fontSize: 22, marginTop: 4 }}>{market.live ? "How the crowd moved (30 days)" : "How the call moved"}</h3>
            </div>
            <div className="meta">
              <span><i style={{ width: 16, height: 2, background: "var(--teal)", display: "inline-block" }} /> Crowd</span>
              {!market.live && (
                <span><i style={{ width: 16, height: 0, borderTop: "2px dashed #e0a91c", display: "inline-block" }} /> Committee</span>
              )}
            </div>
          </div>
          <ProbabilityChart history={market.history} />
        </div>
        )}
        <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
        <details className="card pad rules">
          <summary><span className="eyebrow dim">Resolution rules</span><span className="rules-hint">How this market settles</span></summary>
          <p>{market.description}</p>
          {market.extraRules && <p>{market.extraRules}</p>}
        </details>
        <div className="card pad">
          <div className="eyebrow dim">Evidence signals</div>
          <h3 style={{ fontSize: 22, margin: "4px 0 14px" }}>What is moving it</h3>
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            {market.signals.map((s) => (
              <div key={s.label} className="signal">
                <div className={`ic ${s.tone}`}>{s.tone === "up" ? <Trend size={15} /> : s.tone === "down" ? <Down size={15} /> : <Minus size={15} />}</div>
                <div>
                  <b>{s.label}</b> <span style={{ marginLeft: 6, fontWeight: 600 }}>{s.value}</span>
                  <div className="muted" style={{ fontSize: 13 }}>{s.note}</div>
                </div>
              </div>
            ))}
          </div>
        </div>
        </div>
      </div>
        }
      />
    </div>
  );
}
