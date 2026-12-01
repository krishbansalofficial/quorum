import Link from "next/link";
import { Arrow, Bars, Doc, Users } from "@/components/Icons";
import { MarketFeed } from "@/components/MarketFeed";
import { ago } from "@/lib/ago";
import { recentDebates, type RecentDebate } from "@/lib/debates";
import { baselineConsensus } from "@/lib/engine";
import { lean } from "@/lib/forecast";
import { listMarkets } from "@/lib/providers";

export const dynamic = "force-dynamic";

export default async function Discover() {
  const [live, recent] = await Promise.all([listMarkets(), recentDebates()]);
  const latest = new Map(recent.map((d) => [d.id, d]));
  const markets = live.map((m) => {
    const d = latest.get(m.id);
    return { ...m, consensus: baselineConsensus(m), saved: d && { prob: d.committee, at: d.at } };
  });
  // Where the specialists' own read (before the crowd anchor) differs enough from the crowd to be worth a look,
  // using the same test as the market page's callout. Biggest gaps first.
  const gap = (d: RecentDebate) => lean(d.committeeAlone ?? d.committee, d.crowd);
  const disagree = recent.filter((d) => gap(d)).sort((a, b) => gap(b)!.logitGap - gap(a)!.logitGap).slice(0, 4);
  const lately = recent.filter((d) => !disagree.includes(d)).slice(0, 4);
  const platforms = new Set(markets.map((m) => m.platform)).size;
  const contested = markets.filter((m) => m.marketProb >= 0.25 && m.marketProb <= 0.75).length;

  return (
    <>
      <section style={{ padding: "64px 0 48px" }}>
        <h1 className="display" style={{ marginTop: 18 }}>
          Prediction markets,<br /><span className="accent">debated.</span>
        </h1>
        <p className="lede" style={{ marginTop: 24 }}>
          Quorum turns live prediction markets into a short, readable debate between AI specialists —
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

      {disagree.length > 0 && (
        <section style={{ borderTop: "1px solid var(--line)", paddingTop: 44, marginBottom: 48 }}>
          <div className="eyebrow">Worth a second look</div>
          <h2 className="section-title">Where the committee disagrees with the crowd</h2>
          <p className="muted" style={{ marginTop: 4, marginBottom: 22 }}>
            Recent debates where the specialists&apos; read is far from the market price. A disagreement isn&apos;t a tip: open one and see why.
          </p>
          <div className="grid-2">{disagree.map((d) => <DebatedCard key={d.id} d={d} />)}</div>
        </section>
      )}

      {lately.length > 0 && (
        <section style={{ borderTop: "1px solid var(--line)", paddingTop: 44, marginBottom: 48 }}>
          <div className="eyebrow">Already argued</div>
          <h2 className="section-title">Recently debated</h2>
          <p className="muted" style={{ marginTop: 4, marginBottom: 22 }}>Read the latest debate for free, or re-run it with today&apos;s news.</p>
          <div className="grid-2">{lately.map((d) => <DebatedCard key={d.id} d={d} />)}</div>
        </section>
      )}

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
          <h2 className="section-title">How a call is made</h2>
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

/** A market someone has debated recently: the committee's call next to the crowd's price at the time. */
function DebatedCard({ d }: { d: RecentDebate }) {
  const g = lean(d.committeeAlone ?? d.committee, d.crowd);
  return (
    <Link href={`/markets/${d.id}`} className="card mcard">
      <div className="meta" style={{ marginTop: 0 }}>
        <span className="live"><span className="dot green" /> {d.platform.toUpperCase()}</span>
        <span>Debated {ago(d.at)}</span>
      </div>
      <div className="q">{d.question}</div>
      <div className="row">
        <div>
          <div className="eyebrow dim" style={{ fontSize: 10 }}>Committee</div>
          <span className="big-pct">{Math.round(d.committee * 100)}%</span> <b style={{ fontSize: 14 }}>yes</b>
        </div>
        <div style={{ textAlign: "right" }}>
          <div className="eyebrow dim" style={{ fontSize: 10 }}>Crowd then</div>
          <span className="big-pct" style={{ color: "var(--muted)" }}>{Math.round(d.crowd * 100)}%</span> <b style={{ fontSize: 14, color: "var(--muted)" }}>yes</b>
          {g && <div className="muted" style={{ fontSize: 12.5 }}>Specialists lean {g.tier} {g.side}</div>}
        </div>
      </div>
    </Link>
  );
}
