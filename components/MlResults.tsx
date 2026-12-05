import results from "../ml/reports/results.json" with { type: "json" };
import stacking from "../ml/models/stacking.json" with { type: "json" };
import { AGENTS } from "@/lib/agents";
import type { AgentId } from "@/lib/types";

/**
 * The offline ML results (ml/), read at build time from the files the training scripts write, so this section
 * always shows what was last trained and committed. Static: no database or API call.
 */
const NAMES: Record<string, string> = {
  crowd: "Crowd (market price)",
  recalibrated_crowd: "Recalibrated crowd",
  logistic: "Logistic regression",
  lightgbm: "LightGBM",
};
const signed = (x: number) => `${x >= 0 ? "+" : "−"}${Math.abs(x).toFixed(4)}`;
const verdict = (lo: number, hi: number) => (hi < 0 ? "better" : lo > 0 ? "worse" : "tie");

export default function MlResults() {
  const rows = Object.entries(results.overall) as [string, (typeof results.overall)["crowd"]][];
  const weights = Object.entries(stacking.coefficients).sort((a, b) => b[1] - a[1]);
  const [d, lo, hi] = stacking.stacking_vs_committee;
  return (
    <>
      <h2 style={{ fontSize: 26, marginTop: 36 }}>Can a model beat the crowd?</h2>
      <p className="muted" style={{ marginTop: 6 }}>
        Trained on {results.n_train + results.n_test} resolved Polymarket and Kalshi markets, each seen 7 days before its scheduled
        close, using only what was known then. Scored on the latest {results.events_test} events, held out. Brier score: lower is
        better. Intervals are 95%, resampling whole events.
      </p>
      <table style={{ width: "100%", marginTop: 14, borderCollapse: "collapse", fontSize: 14 }}>
        <thead>
          <tr style={{ textAlign: "left" }}>
            <th>Model</th><th>Brier</th><th>vs crowd</th><th>Verdict</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(([name, r]) => (
            <tr key={name} style={{ borderTop: "1px solid var(--line, #ddd)" }}>
              <td>{NAMES[name] ?? name}</td>
              <td>{r.test_brier.toFixed(4)}</td>
              <td>{name === "crowd" ? "—" : `${signed(r.brier_vs_crowd)} [${signed(r.brier_vs_crowd_lo)}, ${signed(r.brier_vs_crowd_hi)}]`}</td>
              <td>{name === "crowd" ? "baseline" : verdict(r.brier_vs_crowd_lo, r.brier_vs_crowd_hi)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="muted" style={{ marginTop: 8 }}>
        A week out, nothing learned from price history beats the price itself. That is why the committee reads the news, the rules and the
        order book instead.
      </p>

      <h2 style={{ fontSize: 26, marginTop: 36 }}>Learned weights</h2>
      <p className="muted" style={{ marginTop: 6 }}>
        A logistic regression fit on {stacking.n} resolved committee calls, given each specialist&apos;s number and the crowd&apos;s. Against the
        committee as shipped: {signed(d)} Brier [{signed(lo)}, {signed(hi)}], {verdict(lo, hi) === "tie" ? "no clear difference yet" : verdict(lo, hi)}.
      </p>
      <div className="stats" style={{ marginTop: 14 }}>
        {weights.map(([id, w]) => (
          <div className="stat" key={id}>
            <div className="k">{id === "crowd" ? "Crowd" : AGENTS[id as AgentId]?.name ?? id}</div>
            <div className="v">{w.toFixed(2)}</div>
          </div>
        ))}
      </div>
    </>
  );
}
