import Link from "next/link";
import { notFound } from "next/navigation";
import { Back, Bars, Clock, Down, Minus, Trend, Users } from "@/components/Icons";
import { MarketDetail } from "@/components/MarketDetail";
import { ProbabilityChart } from "@/components/ProbabilityChart";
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
  const yes = Math.round(market.marketProb * 100);

  return (
    <div style={{ paddingTop: 28 }}>
      <Link href="/" className="muted" style={{ display: "inline-flex", gap: 6, alignItems: "center", fontSize: 13.5 }}>
        <Back size={14} /> All markets
      </Link>
      <div style={{ display: "flex", gap: 10, alignItems: "center", marginTop: 18 }}>
        <span className="chip">{market.category}</span>
        {market.live ? (
          <span className="live"><span className="dot green" /> LIVE ON {market.platform.toUpperCase()}</span>
        ) : (
          <span className="chip">DEMO · {market.platform.toUpperCase()}</span>
        )}
      </div>
      <h1 style={{ fontSize: "clamp(34px, 5vw, 56px)", lineHeight: 1.05, marginTop: 14, maxWidth: 900 }}>{market.question}</h1>
      <p className="lede" style={{ fontSize: 16.5, maxWidth: 760 }}>{market.description}</p>
      <div className="meta" style={{ borderTop: "1px solid var(--line)", borderBottom: "1px solid var(--line)", padding: "12px 0", margin: "18px 0 26px" }}>
        <span><Clock size={13} /> Resolves {market.resolves}</span>
        <span><Bars size={13} /> {market.volume} volume</span>
        {market.traders !== undefined && <span><Users size={13} /> {market.traders.toLocaleString()} traders</span>}
      </div>

      <MarketDetail
        market={market}
        baseline={baseline}
        crowd={
        <div className="card pad crowd">
          <div className="eyebrow dim">Market pricing</div>
          <h3 style={{ fontSize: 22, margin: "4px 0 14px" }}>The crowd says</h3>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
            <div className="box" style={{ background: "var(--teal-soft)", color: "var(--teal)" }}>
              <div className="k">YES</div><div className="v">{yes}%</div>
            </div>
            <div className="box" style={{ background: "var(--red-soft)", color: "var(--red)" }}>
              <div className="k">NO</div><div className="v">{100 - yes}%</div>
            </div>
          </div>
          <div style={{ borderTop: "1px solid var(--line)", marginTop: 16, paddingTop: 12 }}>
            <div className="eyebrow dim" style={{ fontSize: 10 }}>{market.changeLabel ?? "Since yesterday"}</div>
            <b style={{ color: market.change24h >= 0 ? "var(--teal)" : "var(--red)", fontSize: 18 }}>
              {market.change24h >= 0 ? "+" : ""}{market.change24h.toFixed(1)} pts
            </b>
          </div>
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
        }
      />
    </div>
  );
}
