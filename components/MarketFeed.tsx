"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { postsForMarket } from "@/lib/sources";
import type { Category, ConsensusResult, Market } from "@/lib/types";
import { ArrowUR, Bars, Clock, Search, Users } from "./Icons";
import { usePlan } from "./PlanProvider";

export type FeedMarket = Market & { consensus: ConsensusResult | null };

const CATS: ("All markets" | Category)[] = ["All markets", "Politics", "Economy", "World", "Climate", "Technology", "Culture"];

export function MarketFeed({ markets }: { markets: FeedMarket[] }) {
  const [cat, setCat] = useState<(typeof CATS)[number]>("All markets");
  const [q, setQ] = useState("");
  const { pro, follows } = usePlan();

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
          {CATS.map((c) => (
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
          const chatter = pro ? postsForMarket(m, follows).length : 0;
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
                      <b style={{ fontSize: 14 }}>{c.leaning}</b>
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
        {shown.length === 0 && <p className="muted">No markets match that search.</p>}
      </div>
    </>
  );
}
