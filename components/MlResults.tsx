import stacking from "../ml/models/stacking.json" with { type: "json" };
import { AGENTS } from "@/lib/agents";
import type { AgentId } from "@/lib/types";

const signed = (x: number) => `${x >= 0 ? "+" : "−"}${Math.abs(x).toFixed(4)}`;
const verdict = (lo: number, hi: number) => (hi < 0 ? "better" : lo > 0 ? "worse" : "tie");

export default function MlResults() {
  const weights = Object.entries(stacking.coefficients).sort((a, b) => b[1] - a[1]);
  const [d, lo, hi] = stacking.stacking_vs_committee;
  return (
    <>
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
