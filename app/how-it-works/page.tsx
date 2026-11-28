import { AGENTS } from "@/lib/agents";

export default function HowItWorks() {
  return (
    <div style={{ paddingTop: 44, maxWidth: 820 }}>
      <div className="eyebrow">Method</div>
      <h1 style={{ fontSize: "clamp(36px, 5vw, 56px)", marginTop: 10 }}>An investment committee, not a lone bot.</h1>
      <p className="lede">
        Single AI agents can hallucinate or lock onto one narrow argument. Research on multi-agent debate (Du et al., 2023)
        shows that models which critique each other make fewer errors. We apply that to prediction markets.
      </p>

      <h2 style={{ fontSize: 26, marginTop: 36 }}>The committee</h2>
      <div className="src-list" style={{ marginTop: 14 }}>
        {Object.values(AGENTS).map((a) => (
          <div key={a.id} className="src-item">
            <div className="avatar" style={{ background: a.color }}>{a.initials}</div>
            <div>
              <b>{a.name}</b> <span className="muted">· {a.role}</span>
              {a.proOnly && <span className="chip gold" style={{ marginLeft: 8, fontSize: 9 }}>PRO</span>}
              <div style={{ fontSize: 14, color: "var(--ink-2)" }}>{a.brief}</div>
            </div>
            <span className="muted" style={{ marginLeft: "auto", fontFamily: "var(--mono)", fontSize: 12 }}>weight {Math.round(a.weight * 100)}</span>
          </div>
        ))}
      </div>

      <h2 style={{ fontSize: 26, marginTop: 36 }}>Three rounds</h2>
      <div className="src-list" style={{ marginTop: 14 }}>
        {[
          ["1 · Opening reads", "Each specialist reads the market independently and commits to a probability with evidence."],
          ["2 · Cross-examination", "Every specialist challenges another's weakest point. Scout challenges whoever disagrees most with your sources."],
          ["3 · Revised calls", "Challenged specialists move toward the group or defend their number. Unchallenged ones hold."],
          ["Verdict", "The final call is a weighted average of revised calls. Confidence falls as the agents' numbers spread apart."],
        ].map(([t, d]) => (
          <div key={t} className="src-item" style={{ display: "block" }}>
            <b>{t}</b>
            <div style={{ fontSize: 14, color: "var(--ink-2)" }}>{d}</div>
          </div>
        ))}
      </div>

      <p className="muted" style={{ marginTop: 30, fontSize: 13.5 }}>
        Market Consensus is a decision aid, not financial advice. The feed shows live Polymarket and Kalshi markets with real prices; the practice markets at /demo use scripted arguments and illustrative data.
      </p>
    </div>
  );
}
