"use client";

import Link from "next/link";
import { useRef, useState } from "react";
import { AGENTS, CORE_AGENTS } from "@/lib/agents";
import { postsForMarket } from "@/lib/sources";
import type { AgentId, ConsensusResult, DebateEvent, DebateMessage, Market, Round } from "@/lib/types";
import { Check, Lock, Play, Reply, Star, Users } from "./Icons";
import { usePlan } from "./PlanProvider";

type RoundState = { round: Round; title: string; subtitle: string; messages: DebateMessage[] };
const pct = (p: number) => `${Math.round(p * 100)}%`;

function Avatar({ id }: { id: AgentId }) {
  return <div className="avatar" style={{ background: AGENTS[id].color }}>{AGENTS[id].initials}</div>;
}

export function MarketDetail({
  market,
  baseline,
  crowd,
  insights,
}: {
  market: Market;
  baseline: ConsensusResult | null;
  crowd: React.ReactNode;
  insights: React.ReactNode;
}) {
  const { pro, follows } = usePlan();
  const [status, setStatus] = useState<"idle" | "running" | "done" | "error">("idle");
  const [rounds, setRounds] = useState<RoundState[]>([]);
  const [active, setActive] = useState<string | null>(null);
  const [result, setResult] = useState<ConsensusResult | null>(null);
  const [error, setError] = useState("");
  const debateRef = useRef<HTMLDivElement>(null);

  // Demo markets have sample posts we can count up front. Live markets' posts are only fetched when the
  // committee convenes, so all we know beforehand is how many followed sources can be read live (not X).
  const relevantPosts = pro && !market.live ? postsForMarket(market, follows) : [];
  const liveSources = pro && market.live ? follows.filter((f) => f.platform !== "x").length : 0;
  const scoutHasNothing = pro && (market.live ? liveSources === 0 : relevantPosts.length === 0);
  const shown = result ?? baseline;
  const personalised = !!result?.withoutSourcesProb;

  async function run() {
    setStatus("running");
    setRounds([]);
    setResult(null);
    setError("");
    debateRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    try {
      const res = await fetch(`/api/debate/${market.id}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ pro, follows }),
      });
      if (!res.ok || !res.body) throw new Error(`Server returned ${res.status}`);
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        const parts = buf.split("\n\n");
        buf = parts.pop() ?? "";
        for (const part of parts) {
          const line = part.trim();
          if (line.startsWith("data:")) handle(JSON.parse(line.slice(5)) as DebateEvent);
        }
      }
      setStatus("done");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong");
      setStatus("error");
    }
  }

  function handle(e: DebateEvent) {
    switch (e.type) {
      case "round":
        setRounds((r) => [...r, { round: e.round, title: e.title, subtitle: e.subtitle, messages: [] }]);
        break;
      case "message_start":
        setActive(e.message.id);
        setRounds((r) => {
          const copy = [...r];
          const last = { ...copy[copy.length - 1] };
          last.messages = [...last.messages, { ...e.message, text: "" }];
          copy[copy.length - 1] = last;
          return copy;
        });
        break;
      case "delta":
        setRounds((r) => {
          const copy = [...r];
          const last = { ...copy[copy.length - 1] };
          last.messages = last.messages.map((m) => (m.id === e.id ? { ...m, text: m.text + e.text } : m));
          copy[copy.length - 1] = last;
          return copy;
        });
        break;
      case "message_end":
        setActive(null);
        break;
      case "consensus":
        setResult(e.result);
        break;
      case "error":
        setError(e.message);
        break;
    }
  }

  const markerLeft = `${Math.round(market.marketProb * 100)}%`;

  return (
    <>
      {/* ---------- verdict + crowd ---------- */}
      <div className="top-grid">
        <div className="verdict">
          {shown ? (
            <>
              <div className="conf"><div className="k">CONFIDENCE</div><div className="v">{pct(shown.confidence)}</div></div>
              <div className="eyebrow">Weighted consensus call</div>
              <div style={{ display: "flex", alignItems: "baseline", marginTop: 8, flexWrap: "wrap", gap: 6 }}>
                <span className="pct">{pct(shown.prob)}</span>
                <span className="lean">{shown.leaning}</span>
              </div>
              {personalised && (
                <div style={{ marginTop: 10 }}>
                  <span className="personal"><Star size={13} /> Personalised with your sources · committee alone said {pct(result!.withoutSourcesProb!)}</span>
                </div>
              )}
              <div className="bar">
                <i style={{ width: pct(shown.prob) }} />
                <span className="mk" style={{ left: markerLeft }} data-l={`crowd ${pct(market.marketProb)}`} />
              </div>
              <p>{shown.summary}</p>
              <div className="foot">
                <span>{result ? "Updated just now" : "Last committee run"}</span>
                <span>·</span>
                <span>{shown.edge === 0 ? "Agrees with the crowd" : `${shown.edge > 0 ? "+" : ""}${shown.edge} pts vs the crowd`}</span>
                <span>·</span>
                <span>Agents spread {shown.spread} pts</span>
              </div>
            </>
          ) : (
            <>
              <div className="eyebrow">Weighted consensus call</div>
              <p style={{ marginTop: 10 }}>No call yet. Convene the committee below for a live read from four specialists.</p>
            </>
          )}
        </div>
        {crowd}
      </div>

      {insights}

      {/* ---------- debate ---------- */}
      <section ref={debateRef} className="card pad" style={{ marginTop: 20, scrollMarginTop: 20 }}>
        <div style={{ display: "flex", justifyContent: "space-between", gap: 16, alignItems: "flex-end", flexWrap: "wrap" }}>
          <div>
            <div className="eyebrow dim">The debate</div>
            <h2 className="section-title" style={{ fontSize: 30 }}>Four reads, one call</h2>
            <p className="muted" style={{ margin: "4px 0 0", maxWidth: 560 }}>
              Watch the committee argue it out: independent reads, a round of cross-examination, then revised calls that feed the weighted consensus.
            </p>
          </div>
          <button className="btn btn-dark" onClick={run} disabled={status === "running"}>
            <Play size={14} />
            {status === "running" ? "Debating…" : status === "idle" ? "Convene the committee" : "Run it again"}
          </button>
        </div>

        <div className="roster" style={{ marginTop: 22 }}>
          {CORE_AGENTS.map((id) => (
            <div key={id} className="member">
              <Avatar id={id} />
              <div className="nm">{AGENTS[id].name}</div>
              <div className="rl">{AGENTS[id].role}</div>
              <div className="w">weight {Math.round(AGENTS[id].weight * 100)}</div>
            </div>
          ))}
          <div className={`member ${pro ? "" : "locked"}`} style={pro ? { borderColor: "var(--gold)" } : undefined}>
            <div style={{ display: "flex", justifyContent: "space-between" }}>
              <Avatar id="scout" />
              {!pro && <Lock size={14} />}
            </div>
            <div className="nm">{AGENTS.scout.name} <span className="chip gold" style={{ fontSize: 9 }}>PRO</span></div>
            <div className="rl">Argues from {pro ? `your ${follows.length} source${follows.length === 1 ? "" : "s"}` : "sources you follow"}</div>
            <div className="w">
              {!pro
                ? "locked on Free"
                : market.live
                  ? `${liveSources} source${liveSources === 1 ? "" : "s"} checked live`
                  : `${relevantPosts.length} relevant post${relevantPosts.length === 1 ? "" : "s"} here`}
            </div>
          </div>
        </div>

        {!pro && (
          <div className="upsell">
            <div style={{ display: "flex", gap: 12, alignItems: "center" }}>
              <Users />
              <div>
                <b>Bring the voices you trust into the room.</b>
                <div style={{ fontSize: 13.5 }}>Pro adds Scout, who argues from the subreddits, Substack newsletters and X accounts you follow.</div>
              </div>
            </div>
            <Link href="/following" className="btn btn-dark">See Following</Link>
          </div>
        )}
        {scoutHasNothing && (
          <div className="upsell">
            <div style={{ fontSize: 14 }}>
              {market.live ? (
                <>
                  <b>None of your sources can be read on live markets.</b> Scout reads subreddits and Substack newsletters
                  here; X accounts only appear on demo markets. Without one, Scout sits out and its weight goes back to the committee.
                </>
              ) : (
                <>
                  <b>None of your sources have posted about this market.</b> Scout will sit out and its weight goes back to the committee.
                </>
              )}
            </div>
            <Link href="/following" className="btn btn-ghost">Add sources</Link>
          </div>
        )}

        {status === "idle" && (
          <p className="muted" style={{ textAlign: "center", padding: "30px 0 6px" }}>
            Press <b>Convene the committee</b> to watch the debate stream in.
          </p>
        )}

        {rounds.map((r) => (
          <div key={r.round}>
            <div className="round-head">
              <span className="num">ROUND {r.round}</span>
              <h3>{r.title}</h3>
              <span className="muted" style={{ fontSize: 13.5 }}>{r.subtitle}</span>
            </div>
            {r.messages.map((m) => (
              <Message key={m.id} m={m} typing={active === m.id} />
            ))}
          </div>
        ))}

        {status === "running" && !active && rounds.length > 0 && (
          <div className="typing"><span className="dot" /> The committee is conferring…</div>
        )}
        {error && <p className="err">{error}</p>}

        {result && <Breakdown result={result} />}
      </section>

      <div className="disclaimer">
        <Link href="/" style={{ fontWeight: 600, color: "var(--ink)" }}>← Back to discover</Link>
        <span>Probabilities are a guide, not a guarantee. Not financial advice. {market.live ? `Prices from ${market.platform}.` : "Demo data."}</span>
      </div>
    </>
  );
}

function Message({ m, typing }: { m: DebateMessage; typing: boolean }) {
  const a = AGENTS[m.agent];
  const delta = m.previousProb !== undefined && m.prob !== undefined ? Math.round((m.prob - m.previousProb) * 100) : null;
  return (
    <div className={`msg ${m.kind} ${m.agent === "scout" ? "scout" : ""}`}>
      <Avatar id={m.agent} />
      <div>
        <div className="who">
          {a.name} <span className="rl">{a.role}</span>
          {m.replyTo && (
            <span className="reply"><Reply size={11} /> to {AGENTS[m.replyTo].name}</span>
          )}
        </div>
        {m.headline && <h4>{m.headline}</h4>}
        <p className={typing ? "cursor" : ""}>{m.text}</p>
        {!typing && m.evidence && (
          <div className="evs">
            {m.evidence.map((e) => (
              <span key={e} className="ev"><Check size={12} /> {e}</span>
            ))}
          </div>
        )}
        {!typing && m.citedPosts?.map((p) => (
          <div key={p.text} className="post">
            <div className="src">
              <span className={`ic ${p.sourceId.split(":")[0]}`} style={{ width: 18, height: 18, borderRadius: 5, display: "grid", placeItems: "center", color: "#fff", fontSize: 10 }}>
                {p.sourceId.startsWith("x:") ? "𝕏" : p.sourceId.startsWith("substack:") ? "S" : "r"}
              </span>
              <b>{p.author}</b> in {p.sourceId.split(":")[1]} · {p.ago} · {p.engagement}
              <span className={`chip ${p.stance === "no" ? "" : "gold"}`} style={{ marginLeft: "auto", fontSize: 9 }}>{p.stance}</span>
            </div>
            {p.text}
          </div>
        ))}
      </div>
      {m.prob !== undefined && (
        <div className="call">
          <div className="k">{m.kind === "revision" ? "REVISED" : "CALL"}</div>
          <div className="v">{pct(m.prob)}</div>
          {delta !== null && (
            <div className="d" style={{ color: delta === 0 ? "var(--muted)" : delta > 0 ? "var(--teal)" : "var(--red)" }}>
              {delta === 0 ? "held" : `${delta > 0 ? "▲" : "▼"} ${Math.abs(delta)} pts`}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function Breakdown({ result }: { result: ConsensusResult }) {
  return (
    <div style={{ borderTop: "1px solid var(--line)", marginTop: 20, paddingTop: 22, animation: "rise .4s ease" }}>
      <div className="round-head" style={{ marginTop: 0 }}>
        <span className="num">VERDICT</span>
        <h3>How the call was weighted</h3>
      </div>
      <div className="weights">
        {result.weights.map((w) => (
          <div key={w.agent} className="wrow">
            <span><b>{AGENTS[w.agent].name}</b></span>
            <span className="track"><i style={{ width: `${w.prob * 100}%`, background: AGENTS[w.agent].color }} /></span>
            <b>{pct(w.prob)}</b>
            <span className="muted" style={{ fontFamily: "var(--mono)", fontSize: 12 }}>×{w.weight.toFixed(2)}</span>
          </div>
        ))}
      </div>
      {result.withoutSourcesProb !== undefined && (
        <div className="compare" style={{ marginTop: 18 }}>
          <div>
            <div className="eyebrow dim" style={{ fontSize: 10 }}>Committee only</div>
            <div style={{ fontSize: 28, fontWeight: 700 }}>{pct(result.withoutSourcesProb)}</div>
          </div>
          <div style={{ background: "#fbefc8", borderColor: "#f0dc9c" }}>
            <div className="eyebrow" style={{ fontSize: 10, color: "var(--gold-ink)" }}>With your sources</div>
            <div style={{ fontSize: 28, fontWeight: 700 }}>{pct(result.prob)}</div>
          </div>
        </div>
      )}
      <p className="muted" style={{ fontSize: 13, marginTop: 14 }}>
        Final call = weighted average of revised calls. Confidence drops as the agents&apos; numbers spread apart ({result.spread} pts here).
      </p>
    </div>
  );
}
