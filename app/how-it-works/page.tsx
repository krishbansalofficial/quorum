import { AGENTS } from "@/lib/agents";
import { CROWD_PRIOR, PROVEN_AFTER } from "@/lib/forecast";
import { PRIOR_STRENGTH } from "@/lib/calibration";

// Every formula here is implemented in lib/forecast.ts (or lib/calibration.ts for the learning). Keep the
// two in step: this page must not claim anything the code doesn't do.

const MATHS: { title: string; formula: string; body: string; source: string }[] = [
  {
    title: "Pooling the specialists",
    formula: "p = σ( Σ wᵢ · logit(pᵢ) ),   logit(p) = ln( p / (1 − p) ),   σ(x) = 1 / (1 + e^−x)",
    body:
      "The four revised calls are averaged in log-odds, not in percentages. That treats a move from 1% to 5% as large and one from 48% to 52% as small, and it doesn't drag every combination toward 50% the way a plain average does.",
    source: "Logarithmic opinion pooling (Genest & Zidek, 1986; Satopää et al., 2014).",
  },
  {
    title: "Anchoring to the crowd",
    formula: "final = σ( (1 − w_c) · logit(p_committee) + w_c · logit(p_crowd) )",
    body: `Prediction-market prices are hard to beat. The committee's pooled call is pooled once more with the crowd's price, which starts with half the weight (w_c = ${CROWD_PRIOR}). As markets resolve, the weight moves toward whichever has scored better, so the committee only pulls away from the market as far as its record earns.`,
    source: "The page still shows the specialists' own number next to the final call.",
  },
  {
    title: "Learning the weights",
    formula: `wᵢ ∝ 1 / Brierᵢ,   w = (${PRIOR_STRENGTH} · w_start + n · w_record) / (${PRIOR_STRENGTH} + n)`,
    body: `Each specialist, and the crowd, is weighted by the inverse of its Brier score on resolved markets: half as wrong, twice the say. The starting weights count as ${PRIOR_STRENGTH} resolved markets, so a few lucky calls can't take over; after ${PRIOR_STRENGTH} markets the record and the start count equally.`,
    source: "Inverse-error weighting with shrinkage toward a prior.",
  },
  {
    title: "Revising after cross-examination",
    formula: "logit(p′) ∈ [ logit(p) − ⅔ · ( logit(p) − logit(lo) ),  logit(p) + ⅔ · ( logit(hi) − logit(p) ) ]",
    body:
      "On live markets each specialist reads the whole cross-examination and revises in its own words. It is told to move only for evidence it lacked or a real flaw in its reasoning, not because colleagues sound sure or agree with each other. How far it may go is capped: within the range of the four opening reads (lo to hi), and at most two-thirds of the way toward the furthest colleague on that side, so one forceful argument can't flip the call. Practice markets, and Scout's challenges, use the fixed rule instead: one DeGroot step of 40% (30% for Scout) toward the group's log-odds mean.",
    source: "Argued revision, bounded in log-odds; DeGroot (1974) for the fixed rule.",
  },
  {
    title: "Scoring",
    formula: "Brier = (1/N) · Σ (p − outcome)²,   outcome ∈ {0, 1}",
    body:
      "The average squared gap between a forecast and what happened. Lower is better; always saying 50% scores 0.250. Each market is scored once, on its first call, and calls are grouped by method version so old and new maths aren't mixed.",
    source: "Brier (1950).",
  },
  {
    title: "Gilbert's hazard rate",
    formula: "λ = −ln(1 − p) / T,   P(next 7 days) = 1 − e^(−7λ)",
    body:
      "For “will X happen by date T” markets, the price p over T days implies a constant daily chance λ. Gilbert compares that with how often such events really happen, alongside the price's volatility in log-odds and the order-flow imbalance near the price.",
    source: "Exponential waiting time (constant-hazard model).",
  },
  {
    title: "Ida's recency weights",
    formula: "weight = 0.5^( age in hours / 72 )",
    body: "A headline's weight halves every three days, and Ida compares the number of headlines in the last 72 hours with the four days before, to tell new developments from repeated coverage.",
    source: "Exponential decay with a 3-day half-life.",
  },
  {
    title: "When we disagree with the market",
    formula: "gap = | logit(p_specialists) − logit(p_crowd) |   shown if gap ≥ 0.75 and the difference is ≥ 8 points",
    body: `Below 1.5 the specialists lean "slightly", below 2.5 "clearly", above that "strongly". The page then prices the trade from the live order book: a contract costs its ask price and pays $1 if its side wins, so expected profit = p × contracts − cost, shown under our specialists' number, our final call and the market's. Kalshi's fee is estimated as 0.07 × contracts × price × (1 − price). The page only says the committee out-scores the market after the current method has beaten it on ${PROVEN_AFTER} resolved markets.`,
    source: "Not a recommendation: an argument with its odds and risks.",
  },
  {
    title: "Confidence",
    formula: "confidence = 0.95 − 0.8 · sd( logit(pᵢ) ),   kept between 45% and 93%",
    body: "An agreement score, not a probability: it falls as the specialists' calls spread apart in log-odds, so disagreement near 5% and near 50% is treated alike.",
    source: "A heuristic; it says how much the committee agrees, not how likely it is to be right.",
  },
];

export default function HowItWorks() {
  return (
    <div style={{ paddingTop: 44, maxWidth: 860 }}>
      <div className="eyebrow">Method</div>
      <h1 style={{ fontSize: "clamp(36px, 5vw, 56px)", marginTop: 10 }}>How the committee works</h1>
      <p className="lede">
        Four AI specialists each read different live data about a market, argue, and revise. Their calls are combined with
        standard forecasting maths, anchored to the crowd&apos;s price, and scored against what actually happens. Research on
        multi-agent debate (Du et al., 2023) found that models which critique each other make fewer errors.
      </p>

      <h2 style={{ fontSize: 26, marginTop: 36 }}>The committee</h2>
      <p className="muted" style={{ margin: "6px 0 0" }}>
        Each specialist gets its own briefing, computed from live data before the debate. They don&apos;t read the same page, so
        their mistakes are less likely to line up, which is what makes combining them worthwhile.
      </p>
      <div className="src-list" style={{ marginTop: 14 }}>
        {Object.values(AGENTS).map((a) => (
          <div key={a.id} className="src-item" style={{ alignItems: "flex-start" }}>
            <div className="avatar" style={{ background: a.color }} aria-hidden="true">{a.initials}</div>
            <div style={{ flex: 1, minWidth: 0 }}>
              <b>{a.name}</b> <span className="muted">· {a.role}</span>
              {a.proOnly && <span className="chip gold" style={{ marginLeft: 8, fontSize: 9 }}>PRO</span>}
              <div style={{ fontSize: 14, color: "var(--ink-2)", marginTop: 2 }}>{a.brief}</div>
              <div className="agent-tags">
                <span className="tag"><span className="k">Reads</span> {a.data}</span>
                <span className="tag"><span className="k">Method</span> {a.method}</span>
              </div>
            </div>
            <span className="muted" style={{ fontFamily: "var(--mono)", fontSize: 12, whiteSpace: "nowrap" }}>starts at {Math.round(a.weight * 100)}%</span>
          </div>
        ))}
      </div>

      <h2 style={{ fontSize: 26, marginTop: 36 }}>Three rounds</h2>
      <div className="src-list" style={{ marginTop: 14 }}>
        {[
          ["1 · Opening reads", "Each specialist reads its own briefing and commits to a probability with evidence, without seeing the others."],
          ["2 · Cross-examination", "Every specialist challenges another's weakest point. Scout challenges whoever disagrees most with your sources."],
          ["3 · Revised calls", "Each specialist weighs the challenges and revises, or defends, its number, within a cap."],
          ["Verdict", "The revised calls are pooled, then anchored to the crowd, with weights learned from resolved markets."],
        ].map(([t, d]) => (
          <div key={t} className="src-item" style={{ display: "block" }}>
            <b>{t}</b>
            <div style={{ fontSize: 14, color: "var(--ink-2)" }}>{d}</div>
          </div>
        ))}
      </div>

      <h2 style={{ fontSize: 26, marginTop: 36 }}>The maths</h2>
      <p className="muted" style={{ margin: "6px 0 0" }}>Exactly what the code computes, with where each idea comes from.</p>
      <div style={{ display: "flex", flexDirection: "column", gap: 14, marginTop: 14 }}>
        {MATHS.map((m) => (
          <section key={m.title} className="card pad maths">
            <h3>{m.title}</h3>
            <code className="formula">{m.formula}</code>
            <p>{m.body}</p>
            <p className="src">{m.source}</p>
          </section>
        ))}
      </div>

      <h2 style={{ fontSize: 26, marginTop: 36 }}>What it can&apos;t do yet</h2>
      <div className="src-list" style={{ marginTop: 14 }}>
        {[
          ["The specialists share one underlying model", "Different briefings reduce correlated errors but don't remove them."],
          ["The record is short", "Learned weights rest on few resolved markets so far; the shrinkage keeps them close to the starting weights until more resolve."],
          ["Confidence is an agreement score", "It measures how much the committee agrees, not how often it is right. Calibration measures that."],
        ].map(([t, d]) => (
          <div key={t} className="src-item" style={{ display: "block" }}>
            <b>{t}</b>
            <div style={{ fontSize: 14, color: "var(--ink-2)" }}>{d}</div>
          </div>
        ))}
      </div>

      <p className="muted" style={{ marginTop: 30, fontSize: 13.5 }}>
        Quorum is a decision aid, not financial advice. The feed shows live Polymarket and Kalshi markets with real prices; the practice markets at /demo use scripted arguments and illustrative data.
      </p>
    </div>
  );
}
