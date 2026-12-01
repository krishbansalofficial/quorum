"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { ago } from "@/lib/ago";
import { AGENTS, CORE_AGENTS } from "@/lib/agents";
import { leaningLabel } from "@/lib/engine";
import { postsForMarket } from "@/lib/sources";
import type { MethodRecord } from "@/lib/calibration";
import type { SavedDebate, PastRun } from "@/lib/debates";
import type { AgentId, ConsensusResult, DebateEvent, DebateMessage, Market, Round } from "@/lib/types";
import { Check, Play, Reply, Star } from "./Icons";
import { Disagreement } from "./Disagreement";
import { usePlan } from "./PlanProvider";

// Layout and states follow DESIGN.md: the verdict card holds the main action and the live progress,
// the movement chart leads the explanation, and arguments are short until expanded.

type Status = "idle" | "running" | "done" | "error";
type RoundState = { round: Round; title: string; subtitle: string; messages: DebateMessage[] };
type Debate = { rounds: RoundState[]; active: string | null; result: ConsensusResult | null; error: string };
const EMPTY: Debate = { rounds: [], active: null, result: null, error: "" };
const pct = (p: number) => `${Math.round(p * 100)}%`;

/** One stream event applied to the debate so far. */
function apply(d: Debate, e: DebateEvent): Debate {
  const inLast = (f: (r: RoundState) => RoundState) => ({ ...d, rounds: [...d.rounds.slice(0, -1), f(d.rounds[d.rounds.length - 1])] });
  switch (e.type) {
    case "round":
      return { ...d, rounds: [...d.rounds, { round: e.round, title: e.title, subtitle: e.subtitle, messages: [] }] };
    case "message_start":
      return { ...inLast((r) => ({ ...r, messages: [...r.messages, { ...e.message, text: "" }] })), active: e.message.id };
    case "delta":
      return inLast((r) => ({ ...r, messages: r.messages.map((m) => (m.id === e.id ? { ...m, text: m.text + e.text } : m)) }));
    case "message_end":
      return { ...d, active: null };
    case "consensus":
      return { ...d, result: e.result };
    case "error":
      return { ...d, error: e.message };
    default:
      return d;
  }
}

const ROUND_TABS: { round: Round; label: string }[] = [
  { round: 1, label: "Opening reads" },
  { round: 2, label: "Cross-examination" },
  { round: 3, label: "Revised calls" },
];

function Avatar({ id }: { id: AgentId }) {
  return <div className="avatar" style={{ background: AGENTS[id].color }} aria-hidden="true">{AGENTS[id].initials}</div>;
}

export function MarketDetail({
  market,
  baseline,
  crowd,
  insights,
  current = null,
  saved = null,
  runs = [],
}: {
  market: Market;
  baseline: ConsensusResult | null;
  crowd: React.ReactNode;
  insights: React.ReactNode;
  /** How the current method has scored (live markets), for the disagreement callout's wording. */
  current?: MethodRecord | null;
  /** The latest saved debate on this live market: shown straight away, so nobody pays to regenerate it. */
  saved?: SavedDebate | null;
  /** Every earlier run of this market's debate, newest first. */
  runs?: PastRun[];
}) {
  const { user, pro, follows } = usePlan();
  const router = useRouter();
  const [status, setStatus] = useState<Status>(saved ? "done" : "idle");
  const [debate, setDebate] = useState<Debate>(() =>
    saved ? { rounds: saved.script.rounds, active: null, result: saved.script.consensus, error: "" } : EMPTY,
  );
  const [savedAt, setSavedAt] = useState<string | null>(saved?.at ?? null);
  const [signup, setSignup] = useState(false); // refused because the visitor's free debate is used up
  const { rounds, active, result } = debate;
  const [fetchError, setFetchError] = useState("");
  const error = fetchError || debate.error;
  const [picked, setPicked] = useState<Round | null>(null); // null: follow the live round
  const [elapsed, setElapsed] = useState(0);

  useEffect(() => {
    if (status !== "running") return;
    const start = Date.now();
    const t = setInterval(() => setElapsed(Math.round((Date.now() - start) / 1000)), 1000);
    return () => clearInterval(t);
  }, [status]);

  // Practice markets have sample posts we can count up front. Live markets' posts are only fetched when
  // the committee convenes, so all we know beforehand is how many sources Scout will check.
  const relevantPosts = pro && !market.live ? postsForMarket(market) : [];
  const scoutHasNothing = pro && (market.live ? follows.length === 0 : relevantPosts.length === 0);
  const shown = status === "running" ? null : (result ?? baseline);
  const personalised = !!result?.withoutSourcesProb;

  async function run() {
    setStatus("running");
    setDebate(EMPTY);
    setSavedAt(null);
    setSignup(false);
    setFetchError("");
    setPicked(null);
    setElapsed(0);
    try {
      const res = await fetch(`/api/debate/${market.id}`, { method: "POST" }); // plan and follows come from the session cookie
      if (!res.ok || !res.body) {
        setSignup(res.headers.get("X-Quorum-Signup") === "1");
        throw new Error((await res.text().catch(() => "")) || `Server returned ${res.status}`);
      }
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = "";
      let failed = false;
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        const parts = buf.split("\n\n");
        buf = parts.pop() ?? "";
        for (const part of parts) {
          const line = part.trim();
          if (!line.startsWith("data:")) continue;
          const event = JSON.parse(line.slice(5)) as DebateEvent;
          if (event.type === "error") failed = true;
          handle(event);
        }
      }
      setStatus(failed ? "error" : "done");
      // Picks up this run in the past-runs list.
      if (!failed && market.live) router.refresh();
    } catch (e) {
      setFetchError(e instanceof Error ? e.message : "Something went wrong");
      setStatus("error");
    }
  }

  const handle = (e: DebateEvent) => setDebate((d) => apply(d, e));

  const liveRound = rounds[rounds.length - 1]?.round ?? null;
  const viewRound = picked ?? liveRound;
  const viewing = rounds.find((r) => r.round === viewRound);
  const movement = movementRows(rounds);

  return (
    <>
      {/* ---------- verdict + crowd ---------- */}
      <section className="verdict-row" aria-label="Verdict">
        <div className="verdict" aria-live="polite">
          {status === "running" ? (
            <Progress step={Math.min(rounds.length, 3)} elapsed={elapsed} live={!!market.live} />
          ) : shown ? (
            <Result shown={shown} market={market} personalised={personalised} fresh={!!result} withoutSources={result?.withoutSourcesProb} />
          ) : (
            <NotConvened market={market} />
          )}
          {status === "error" && (
            <p className="verdict-err" role="alert">
              {error || "The committee couldn't finish. Try again."}
              {signup && !user && <> <Link href="/login" className="link-u" style={{ fontWeight: 600 }}>Sign up free →</Link></>}
            </p>
          )}
          <div className="actions">
            <button type="button" className="btn btn-gold" onClick={run} disabled={status === "running"}>
              <Play size={14} />
              {status === "running" ? "Debating…" : status === "idle" ? (shown ? "Watch the debate" : "Convene the committee") : status === "error" ? "Try again" : market.live ? "Re-run with today's news" : "Run the debate again"}
            </button>
            <span className="foot-note" suppressHydrationWarning>
              {status === "running"
                ? "Streaming as each specialist finishes"
                : result
                  ? `${savedAt ? `Debated ${ago(savedAt)}` : "Convened just now"} · ${result.edge === 0 ? "agrees with the crowd" : `${result.edge > 0 ? "+" : ""}${result.edge} pts vs the crowd`} · agents ${result.spread} pts apart`
                  : market.live
                    ? `About 40 seconds · 4 specialists · 3 rounds${user ? "" : " · one free run without an account"}`
                    : "Practice market · scripted arguments"}
            </span>
          </div>
        </div>
        {crowd}
      </section>

      {/* ---------- where we disagree with the market ---------- */}
      {status === "done" && result && market.live && <Disagreement market={market} result={result} current={current} />}

      {/* ---------- how the debate moved ---------- */}
      {status === "done" && movement.length > 0 && <Movement rows={movement} crowd={market.marketProb} />}

      {/* ---------- the debate ---------- */}
      {rounds.length > 0 && (
        <section className="debate" aria-label="The debate">
          <div className="section-head">
            <h2 className="section-title" style={{ fontSize: 28, margin: 0 }}>The debate</h2>
            {viewing && <span className="muted" style={{ fontSize: 13.5 }}>{viewing.subtitle}</span>}
          </div>
          <div className="round-tabs" role="tablist" aria-label="Rounds">
            {ROUND_TABS.map((t) => {
              const has = rounds.some((r) => r.round === t.round);
              return (
                <button
                  key={t.round}
                  type="button"
                  role="tab"
                  aria-selected={viewRound === t.round}
                  disabled={!has}
                  onClick={() => setPicked(t.round === liveRound && status === "running" ? null : t.round)}
                >
                  {t.round} · {t.label}
                  {status === "running" && liveRound === t.round && <span className="live-dot" aria-hidden="true" />}
                </button>
              );
            })}
          </div>
          <div className="args" role="tabpanel">
            {viewing?.messages.map((m) => <Argument key={m.id} m={m} typing={active === m.id} />)}
          </div>
          {status === "running" && !active && <div className="typing"><span className="dot" /> The committee is conferring…</div>}
        </section>
      )}

      {result && <Breakdown result={result} />}

      {/* ---------- earlier runs ---------- */}
      {market.live && runs.length > 1 && <PastRuns runs={runs} />}

      {/* ---------- Scout ---------- */}
      {!pro ? (
        <section className="scout-band" aria-label="Scout">
          <Avatar id="scout" />
          <div style={{ flex: "1 1 380px" }}>
            <b>Bring the voices you trust into the room.</b> Pro adds Scout, who argues from the newsletters and Bluesky accounts you follow.
          </div>
          <Link href="/following" className="btn btn-dark">See Following</Link>
        </section>
      ) : scoutHasNothing ? (
        <section className="scout-band" aria-label="Scout">
          <Avatar id="scout" />
          <div style={{ flex: "1 1 380px" }}>
            {market.live ? (
              <><b>You aren&apos;t following any sources yet.</b> Add a newsletter or Bluesky account and Scout will read it here. Without one, Scout sits out and its weight goes back to the committee.</>
            ) : (
              <><b>This practice market has no sample posts.</b> Scout sits out and its weight goes back to the committee.</>
            )}
          </div>
          {market.live && <Link href="/following" className="btn btn-ghost">Add sources</Link>}
        </section>
      ) : (
        <section className="scout-band" aria-label="Scout">
          <Avatar id="scout" />
          <div style={{ flex: "1 1 380px" }}>
            <b>Scout · your sources:</b>{" "}
            {market.live
              ? `when you convene the committee, Scout checks your ${follows.length} source${follows.length === 1 ? "" : "s"} for posts about this market.`
              : `${relevantPosts.length} sample post${relevantPosts.length === 1 ? "" : "s"} on this practice market.`}
          </div>
          <Link href="/following" className="link-u" style={{ fontWeight: 600 }}>Manage sources</Link>
        </section>
      )}

      {/* ---------- market context ---------- */}
      <section style={{ marginTop: 36 }} aria-label="Market context">
        <div className="eyebrow dim">Market context</div>
        <h2 className="section-title" style={{ fontSize: 28 }}>What the committee read</h2>
        {insights}
      </section>

      <div className="disclaimer">
        <Link href={market.live ? "/" : "/demo"} style={{ fontWeight: 600, color: "var(--ink)" }}>← {market.live ? "Back to discover" : "Back to practice markets"}</Link>
        <span>Probabilities are a guide, not a guarantee. Not financial advice. {market.live ? `Prices from ${market.platform}.` : "Practice market: scripted, illustrative data."}</span>
      </div>
    </>
  );
}

function NotConvened({ market }: { market: Market }) {
  return (
    <>
      <div className="eyebrow">Committee call</div>
      <div className="pct" style={{ color: "#8d86a3", marginTop: 8 }} aria-label="No call yet">––</div>
      <p style={{ marginTop: 14 }}>
        {market.live
          ? "Four AI specialists read this week's news, the price history and the full resolution rules, cross-examine each other, then give one weighted call."
          : "Watch four specialists argue this practice market, then give one weighted call."}
      </p>
      <div className="roster-mini" aria-hidden="true">
        {CORE_AGENTS.map((id) => <Avatar key={id} id={id} />)}
      </div>
    </>
  );
}

function Progress({ step, elapsed, live }: { step: number; elapsed: number; live: boolean }) {
  // CSS transitions don't run on an element's first render, so the classes go on one frame after mounting:
  // otherwise the first bar would appear already filled instead of filling.
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    // A short timer rather than requestAnimationFrame, which browsers pause in background tabs.
    const id = setTimeout(() => setArmed(true), 30);
    return () => clearTimeout(id);
  }, []);
  const at = armed ? step : -1;
  const steps = [
    { t: "Reading the evidence", n: live ? "news, prices and rules" : "practice market" },
    { t: "Opening reads", n: "four independent calls" },
    { t: "Cross-examination", n: "each challenges another" },
    { t: "Revised calls", n: "then one weighted call" },
  ];
  return (
    <>
      <div className="head">
        <div className="eyebrow">Committee in session</div>
        <span className="foot-note">{elapsed}s</span>
      </div>
      {/* Keyed by step so each new stage name fades in rather than swapping. */}
      <h3 key={step} className="progress-title">{steps[step].t}…</h3>
      <ol className="steps">
        {steps.map((s, i) => (
          <li
            key={s.t}
            className={i < at ? "done" : i === at ? "active" : ""}
            aria-current={i === step ? "step" : undefined}
            // How long the active fill takes to approach full: the first stage holds every Claude call (~40s
            // on live markets); the rest only stream text. It never reaches 100% until the stage really ends.
            style={{ "--fill-time": i === 0 ? (live ? "42s" : "1.5s") : "6s" } as React.CSSProperties}
          >
            <i><b /></i>
            <span className="t">{s.t}</span>
            <span className="n">{s.n}</span>
          </li>
        ))}
      </ol>
    </>
  );
}

function Result({
  shown,
  market,
  personalised,
  fresh,
  withoutSources,
}: {
  shown: ConsensusResult;
  market: Market;
  personalised: boolean;
  fresh: boolean;
  withoutSources?: number;
}) {
  return (
    <>
      <div className="head">
        <div>
          <div className="eyebrow">Committee call{fresh ? "" : " · scripted"}</div>
          <div style={{ display: "flex", alignItems: "baseline", marginTop: 8, flexWrap: "wrap", gap: 6 }}>
            <span className="pct">{pct(shown.prob)}</span>
            {/* The number is always the chance of YES; the leaning spells out the other side so 20% can't be read as "20% no". */}
            <span className="lean">chance of YES</span>
          </div>
          {/* From the number, not shown.leaning, so debates saved with the old wording read the same. */}
          <div className="lean-line">{leaningLabel(shown.prob)} · {pct(1 - shown.prob)} chance of NO</div>
        </div>
        <div className="conf-inline">
          <div className="k">Confidence</div>
          <div className="v">{pct(shown.confidence)}</div>
          <div className="n">{shown.spread <= 10 ? "agents mostly agree" : shown.spread <= 25 ? "some disagreement" : "agents split"}</div>
        </div>
      </div>
      {personalised && withoutSources !== undefined && (
        <div style={{ marginTop: 10 }}>
          <span className="personal"><Star size={13} /> Personalised with your sources · committee alone said {pct(withoutSources)}</span>
        </div>
      )}
      <div className="bar" role="img" aria-label={`Committee ${pct(shown.prob)}, crowd ${pct(market.marketProb)}`}>
        <i style={{ width: pct(shown.prob) }} />
        <span className="mk" style={{ left: pct(market.marketProb) }} data-l={`crowd ${pct(market.marketProb)}`} />
      </div>
      <p>{shown.summary}</p>
      {shown.committeeProb !== undefined && shown.crowdWeight !== undefined && (
        <p className="alone">
          Specialists alone: {pct(shown.committeeProb)} · crowd&apos;s weight in the final call: {Math.round(shown.crowdWeight * 100)}%
        </p>
      )}
    </>
  );
}

type MoveRow = { agent: AgentId; open: number; rev: number };

/** Each agent's opening read and revised call, from the streamed rounds. */
function movementRows(rounds: RoundState[]): MoveRow[] {
  const openings = rounds.find((r) => r.round === 1)?.messages.filter((m) => m.prob !== undefined) ?? [];
  const revised = new Map((rounds.find((r) => r.round === 3)?.messages ?? []).map((m) => [m.agent, m.prob]));
  return openings.map((m) => ({ agent: m.agent, open: m.prob!, rev: revised.get(m.agent) ?? m.prob! }));
}

/** "Held at 2%", "Down from 25% to 12%": the move in plain words, naming both ends so the numbers can't be misread. */
function moveText(open: number, rev: number): string {
  const from = Math.round(open * 100);
  const to = Math.round(rev * 100);
  if (from === to) return `Held at ${to}%`;
  return `${to > from ? "Up" : "Down"} from ${from}% to ${to}%`;
}

function Movement({ rows, crowd }: { rows: MoveRow[]; crowd: number }) {
  // Zoom the axis to the span of the numbers (in 10-pt steps): on a 0–100 scale a 3-pt move is invisible.
  const all = [crowd, ...rows.flatMap((r) => [r.open, r.rev])];
  const lo = Math.max(0, Math.floor((Math.min(...all) - 0.05) * 10) / 10);
  const hi = Math.min(1, Math.ceil((Math.max(...all) + 0.05) * 10) / 10);
  const at = (p: number) => `${((p - lo) / (hi - lo)) * 100}%`;
  return (
    <section className="card pad move" aria-label="Who moved, and how far">
      <div className="section-head">
        <h2 className="section-title" style={{ fontSize: 28, margin: 0 }}>Who moved, and how far</h2>
        <span className="move-legend" aria-hidden="true">
          <span className="key ring" /> opening read <span className="key fill" /> revised call <span className="key line" /> crowd
        </span>
      </div>
      <div className="move-rows">
        <div className="move-row move-scale" aria-hidden="true">
          <span />
          <div className="track"><span className="crowd-label" style={{ left: at(crowd) }}>Crowd {pct(crowd)}</span></div>
          <span />
        </div>
        {rows.map((r) => {
          const color = AGENTS[r.agent].color;
          return (
            <div key={r.agent} className="move-row">
              <div className="who">
                <Avatar id={r.agent} />
                <div><b>{AGENTS[r.agent].name}</b><span className="rl">{AGENTS[r.agent].role}</span></div>
              </div>
              <div className="track" aria-hidden="true">
                <span className="axis" />
                <span className="crowd-line" style={{ left: at(crowd) }} />
                <span className="span" style={{ left: at(Math.min(r.open, r.rev)), width: `${(Math.abs(r.rev - r.open) / (hi - lo)) * 100}%`, background: color }} />
                {/* The revised call is a solid dot; the opening read is a wider ring drawn over it, so a held call reads as a target. */}
                <span className="dot" style={{ left: at(r.rev), background: color }} />
                <span className="ring" style={{ left: at(r.open), borderColor: color }} />
              </div>
              <div className="nums">{moveText(r.open, r.rev)}</div>
            </div>
          );
        })}
        <div className="move-row move-scale" aria-hidden="true">
          <span />
          <div className="ends"><span>{pct(lo)}</span><span>{pct(hi)}</span></div>
          <span />
        </div>
      </div>
    </section>
  );
}

/** Badge letter for a cited post, keyed by the platform prefix of its sourceId. */
const SOURCE_GLYPH: Record<string, string> = { substack: "S", bluesky: "B", reddit: "r" };

function Argument({ m, typing }: { m: DebateMessage; typing: boolean }) {
  const [open, setOpen] = useState(false);
  const a = AGENTS[m.agent];
  const delta = m.previousProb !== undefined && m.prob !== undefined ? Math.round((m.prob - m.previousProb) * 100) : null;
  const hasMore = m.text.length > 200 || !!m.evidence?.length || !!m.citedPosts?.length;
  const expanded = open || typing;
  return (
    <article className={`arg ${m.kind} ${m.agent === "scout" ? "scout" : ""}`}>
      <div className="top">
        <div className="who">
          <Avatar id={m.agent} />
          <div>
            {a.name}
            <span className="rl">
              {m.replyTo ? <><Reply size={11} /> {m.kind === "revision" ? "persuaded by" : "challenges"} {AGENTS[m.replyTo].name}</> : a.role}
            </span>
          </div>
        </div>
        {m.prob !== undefined && (
          <div className="num">
            {pct(m.prob)}
            {delta !== null && (
              <span className="d" style={{ color: delta === 0 ? "var(--muted)" : delta > 0 ? "var(--teal)" : "var(--red)" }}>
                {delta === 0 ? "held" : `${delta > 0 ? "▲" : "▼"} ${Math.abs(delta)}`}
              </span>
            )}
          </div>
        )}
      </div>
      {m.kind === "opening" && <div className="method-tag">{a.method}</div>}
      {m.headline && <h4>{m.headline}</h4>}
      <p className={`${typing ? "cursor" : ""} ${expanded ? "" : "clamp"}`}>{m.text}</p>
      {expanded && !typing && m.evidence && m.evidence.length > 0 && (
        <div className="evs">
          {m.evidence.map((e) => (
            <span key={e} className="ev"><Check size={12} /> {e}</span>
          ))}
        </div>
      )}
      {expanded && !typing && m.citedPosts?.map((p) => (
        <div key={p.text} className="post">
          <div className="src">
            <span className={`ic ${p.sourceId.split(":")[0]}`} style={{ width: 18, height: 18, borderRadius: 5, display: "grid", placeItems: "center", color: "#fff", fontSize: 10 }} aria-hidden="true">
              {SOURCE_GLYPH[p.sourceId.split(":")[0]] ?? "•"}
            </span>
            <b>{p.author}</b> in {p.sourceId.split(":")[1]} · {p.ago} · {p.engagement}
            <span className={`chip ${p.stance === "no" ? "" : "gold"}`} style={{ marginLeft: "auto", fontSize: 9 }}>{p.stance}</span>
          </div>
          {p.text}
        </div>
      ))}
      {!typing && hasMore && (
        <button type="button" className="more" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
          {open ? "Show less" : m.citedPosts?.length ? `Read the argument and ${m.citedPosts.length} post${m.citedPosts.length > 1 ? "s" : ""}` : "Read the full argument"}
        </button>
      )}
    </article>
  );
}

function Breakdown({ result }: { result: ConsensusResult }) {
  return (
    <section className="card pad" style={{ marginTop: 20 }} aria-label="How the call was weighted">
      <div className="section-head">
        <h2 className="section-title" style={{ fontSize: 24, margin: 0 }}>How the call was weighted</h2>
        <span className="muted" style={{ fontSize: 13 }}>Final call = weighted average of revised calls</span>
      </div>
      <div className="weights" style={{ marginTop: 16 }}>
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
      <p className="muted" style={{ fontSize: 13, marginTop: 14, marginBottom: 0 }}>
        Confidence drops as the agents&apos; numbers spread apart ({result.spread} pts here).
      </p>
    </section>
  );
}

/** Every run of this market's debate: the call moves as the news and the price do. */
function PastRuns({ runs }: { runs: PastRun[] }) {
  return (
    <section className="card pad runs" aria-label="Earlier runs">
      <div className="section-head">
        <h2 className="section-title" style={{ fontSize: 28, margin: 0 }}>Every run of this debate</h2>
        <span className="muted" style={{ fontSize: 13.5 }}>Re-running reads the latest news and prices, so the call can move.</span>
      </div>
      <table className="runs-table">
        <thead>
          <tr><th>When</th><th>Committee</th><th>Crowd then</th><th /></tr>
        </thead>
        <tbody>
          {runs.map((r) => (
            <tr key={r.at}>
              <td suppressHydrationWarning>{ago(r.at)}</td>
              <td><b>{pct(r.committee)}</b></td>
              <td>{pct(r.crowd)}</td>
              <td>{r.official && <span className="chip" title="Counts on the Calibration page">Scored</span>}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
