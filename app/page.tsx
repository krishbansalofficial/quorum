import Link from "next/link";
import { Arrow, Bars, Doc, Spark, Users } from "@/components/Icons";
import { MarketFeed } from "@/components/MarketFeed";
import { baselineConsensus } from "@/lib/engine";
import { listMarkets } from "@/lib/providers";

export const dynamic = "force-dynamic";

export default async function Discover() {
  const markets = (await listMarkets()).map((m) => ({ ...m, consensus: baselineConsensus(m) }));
  const platforms = new Set(markets.map((m) => m.platform)).size;
  const contested = markets.filter((m) => m.marketProb >= 0.25 && m.marketProb <= 0.75).length;

  return (
    <>
      <section style={{ padding: "64px 0 48px" }}>
        <span className="chip" style={{ display: "inline-flex", gap: 6, alignItems: "center" }}><Spark size={12} /> The clearer way in</span>
        <h1 className="display" style={{ marginTop: 18 }}>
          Know the signal.<br /><span className="accent">Skip the noise.</span>
        </h1>
        <p className="lede" style={{ marginTop: 24 }}>
          Market Consensus turns live prediction markets into a short, readable debate between AI specialists —
          then one weighted call you can sanity-check before you bet.
        </p>
        <div style={{ display: "flex", gap: 18, alignItems: "center", marginTop: 26 }}>
          <a href="#desk" className="btn btn-dark">Browse markets <Arrow /></a>
          <Link href="/following" className="link-u">Follow your own sources →</Link>
        </div>
        <div className="stats" style={{ marginTop: 40 }}>
          <div className="stat"><div className="k">Live markets</div><div className="v">{markets.length}</div></div>
          <div className="stat"><div className="k">Platforms</div><div className="v">{platforms}</div></div>
          <div className="stat"><div className="k">Still contested</div><div className="v">{contested}</div></div>
          <div className="stat"><div className="k">Committee seats</div><div className="v">4 + you</div></div>
        </div>
      </section>

      <section id="desk" style={{ borderTop: "1px solid var(--line)", paddingTop: 44 }}>
        <div className="eyebrow">The desk</div>
        <h2 className="section-title">What deserves your attention</h2>
        <p className="muted" style={{ marginTop: 4, marginBottom: 22 }}>
          The most active questions that are still genuinely open, live from Polymarket and Kalshi. Open one and convene the committee.
        </p>
        {markets.length > 0 ? (
          <MarketFeed markets={markets} />
        ) : (
          <div className="card pad">
            <b>Live markets couldn&apos;t be loaded right now.</b>
            <p className="muted" style={{ margin: "6px 0 0" }}>
              Polymarket and Kalshi didn&apos;t respond. Try again in a minute, or open the{" "}
              <Link href="/demo" className="link-u">practice markets</Link>, which debate without live data.
            </p>
          </div>
        )}
      </section>

      <section style={{ borderTop: "1px solid var(--line)", marginTop: 56, paddingTop: 44 }} className="grid-2">
        <div>
          <div className="eyebrow">The short read</div>
          <h2 className="section-title">Research depth, without the research project.</h2>
          <p className="muted" style={{ fontSize: 16 }}>
            One AI agent on its own can hallucinate or fixate. We make specialists argue first, then weight what survives.
          </p>
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          {[
            { i: <Doc />, t: "Specialists read the market", d: "Quant, news, domain and risk agents each form an independent call." },
            { i: <Users />, t: "They cross-examine each other", d: "Every agent challenges another's weakest point, then revises — or defends — its number." },
            { i: <Bars />, t: "You get one weighted call", d: "Plus how much they disagreed, so you know how much to trust it." },
          ].map((s, k) => (
            <div key={k} className="card step">
              <span className="n">0{k + 1}</span>
              <div className="ic">{s.i}</div>
              <div><h4>{s.t}</h4><p>{s.d}</p></div>
            </div>
          ))}
        </div>
      </section>
    </>
  );
}
