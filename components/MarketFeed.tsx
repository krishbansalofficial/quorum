"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { ago } from "@/lib/ago";
import type { SearchHit } from "@/lib/providers";
import { postsForMarket } from "@/lib/sources";
import type { Category, ConsensusResult, Market } from "@/lib/types";
import { ArrowUR, Bars, Clock, Search, Users } from "./Icons";
import { usePlan } from "./PlanProvider";

/** `saved`: the latest saved debate's call on a live market, if anyone has run one. */
export type FeedMarket = Market & { consensus: ConsensusResult | null; saved?: { prob: number; at: string } };

const CATS: ("All markets" | Category)[] = ["All markets", "Politics", "Economy", "World", "Climate", "Technology", "Culture"];

export function MarketFeed({ markets }: { markets: FeedMarket[] }) {
  const [cat, setCat] = useState<(typeof CATS)[number]>("All markets");
  const [q, setQ] = useState("");
  const { pro } = usePlan();
  const [hits, setHits] = useState<SearchHit[] | null>(null); // null: not searched (or still searching)

  // Searches both platforms too, so markets outside the feed can be found and debated. Debounced.
  useEffect(() => {
    const query = q.trim();
    setHits(null);
    if (query.length < 2) return;
    const ctl = new AbortController();
    const t = setTimeout(() => {
      fetch(`/api/search?q=${encodeURIComponent(query)}`, { signal: ctl.signal })
        .then((r) => (r.ok ? r.json() : { hits: [] }))
        .then((d: { hits: SearchHit[] }) => setHits(d.hits))
        .catch(() => {});
    }, 350);
    return () => {
      clearTimeout(t);
      ctl.abort();
    };
  }, [q]);

  // Only categories the feed actually has, so no tab opens onto nothing.
  const cats = CATS.filter((c) => c === "All markets" || markets.some((m) => m.category === c));

  const shown = useMemo(
    () =>
      markets.filter(
        (m) =>
          (cat === "All markets" || m.category === cat) &&
          (!q || `${m.question} ${m.keywords.join(" ")}`.toLowerCase().includes(q.toLowerCase())),
      ),
    [markets, cat, q],
  );

  return (
    <>
      <div className="filters">
        <div className="tabs">
          {cats.map((c) => (
            <button key={c} className={c === cat ? "on" : ""} onClick={() => setCat(c)}>{c}</button>
          ))}
        </div>
        <label className="search">
          <Search />
          <input placeholder="Search markets" value={q} onChange={(e) => setQ(e.target.value)} />
        </label>
      </div>

      <div className="grid-2">
        {shown.map((m) => {
          const c = m.consensus;
          const chatter = pro && !m.live ? postsForMarket(m).length : 0;
          return (
            <Link key={m.id} href={`/markets/${m.id}`} className="card mcard">
              <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
                <span className="chip">{m.category}</span>
                {m.live ? (
                  <span className="live"><span className="dot green" /> LIVE · {m.platform.toUpperCase()}</span>
                ) : (
                  <span className="chip">DEMO · {m.platform.toUpperCase()}</span>
                )}
                <span style={{ marginLeft: "auto", color: "var(--muted)" }}><ArrowUR /></span>
              </div>
              <div className="q">{m.question}</div>
              {chatter > 0 && (
                <div className="scout-hint"><Users size={14} /> {chatter} post{chatter > 1 ? "s" : ""} from sources you follow</div>
              )}
              <div className="row">
                <div>
                  <div className="eyebrow dim" style={{ fontSize: 10 }}>Committee</div>
                  {c ? (
                    <div style={{ display: "flex", alignItems: "baseline", gap: 8 }}>
                      <span className="big-pct">{Math.round(c.prob * 100)}%</span>
                      <b style={{ fontSize: 14 }}>yes</b>
                      <span className="muted" style={{ fontSize: 12.5 }}>· {100 - Math.round(c.prob * 100)}% no</span>
                    </div>
                  ) : m.saved ? (
                    <div style={{ display: "flex", alignItems: "baseline", gap: 8, flexWrap: "wrap" }}>
                      <span className="big-pct">{Math.round(m.saved.prob * 100)}%</span>
                      <b style={{ fontSize: 14 }}>yes</b>
                      <span className="muted" style={{ fontSize: 12.5 }} suppressHydrationWarning>· {100 - Math.round(m.saved.prob * 100)}% no · debated {ago(m.saved.at)}</span>
                    </div>
                  ) : (
                    <b className="muted" style={{ fontSize: 14 }}>Not convened yet</b>
                  )}
                </div>
                <div style={{ textAlign: "right" }}>
                  <div className="eyebrow dim" style={{ fontSize: 10 }}>Crowd odds</div>
                  <div className="odds" style={{ fontSize: 14 }}>
                    <b className="y">{Math.round(m.marketProb * 100)}%</b> yes · <b className="n">{100 - Math.round(m.marketProb * 100)}%</b> no
                  </div>
                  {c && (
                    <span className={`edge ${c.edge < 0 ? "neg" : ""}`}>
                      {c.edge === 0 ? "Agrees with crowd" : `${c.edge > 0 ? "+" : ""}${c.edge} pts vs crowd`}
                    </span>
                  )}
                </div>
              </div>
              <div className="meta">
                <span><Clock size={13} /> Resolves {m.resolves}</span>
                <span><Bars size={13} /> {m.volume} traded</span>
                {m.traders !== undefined && <span><Users size={13} /> {m.traders.toLocaleString()} traders</span>}
              </div>
            </Link>
          );
        })}
        {shown.length === 0 && !q.trim() && <p className="muted">No markets in this category right now.</p>}
        {shown.length === 0 && q.trim() && <p className="muted">Nothing in the feed matches. Searching both platforms below.</p>}
      </div>

      {q.trim().length >= 2 && <SearchResults hits={hits} skip={new Set(shown.map((m) => m.id))} />}
    </>
  );
}

/** Markets from the platforms' own search, beyond the feed. Any of them can be opened and debated. */
function SearchResults({ hits, skip }: { hits: SearchHit[] | null; skip: Set<string> }) {
  const more = hits?.filter((h) => !skip.has(h.id)) ?? [];
  return (
    <section className="search-more" aria-label="More markets" aria-live="polite">
      <div className="eyebrow dim">On Polymarket and Kalshi</div>
      {hits === null ? (
        <p className="muted">Searching…</p>
      ) : more.length === 0 ? (
        <p className="muted">No other open markets match.</p>
      ) : (
        <div className="hit-list">
          {more.map((h) => (
            <Link key={h.id} href={`/markets/${h.id}`} className="hit">
              <span className="q">{h.question}</span>
              <span className="meta">
                <span>{h.platform}</span>
                <span><Clock size={13} /> {h.resolves}</span>
                <span><Bars size={13} /> {h.volume}</span>
              </span>
              <span className="odds"><b className="y">{Math.round(h.prob * 100)}%</b> yes</span>
            </Link>
          ))}
        </div>
      )}
    </section>
  );
}
