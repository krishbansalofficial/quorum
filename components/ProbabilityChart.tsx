import type { Market } from "@/lib/types";

export function ProbabilityChart({ history }: { history: Market["history"] }) {
  const W = 560, H = 210, L = 34, R = 10, T = 10, B = 26;
  const x = (i: number) => L + (i * (W - L - R)) / Math.max(history.length - 1, 1);
  const y = (p: number) => T + (1 - p) * (H - T - B);
  const line = (k: "market" | "consensus") => history.map((h, i) => `${i ? "L" : "M"}${x(i)},${y(h[k] ?? 0)}`).join(" ");
  const area = `${line("market")} L${x(history.length - 1)},${y(0)} L${x(0)},${y(0)} Z`;
  const last = history[history.length - 1];
  // Live markets have no committee history, only crowd prices.
  const hasCommittee = history.every((h) => h.consensus !== undefined);
  const labelEvery = Math.max(2, Math.ceil(history.length / 5));

  return (
    <svg viewBox={`0 0 ${W} ${H}`} width="100%" role="img" aria-label={hasCommittee ? "Market price and committee call over time" : "Market price over time"}>
      {[0, 0.5, 1].map((g) => (
        <g key={g}>
          <line x1={L} x2={W - R} y1={y(g)} y2={y(g)} stroke="var(--line)" />
          <text x={0} y={y(g) + 4} fontSize="10.5" fill="var(--muted)" fontFamily="var(--mono)">{g * 100}%</text>
        </g>
      ))}
      <path d={area} fill="var(--teal)" opacity="0.08" />
      <path d={line("market")} fill="none" stroke="var(--teal)" strokeWidth="2.2" />
      {hasCommittee && <path d={line("consensus")} fill="none" stroke="#e0a91c" strokeWidth="2.2" strokeDasharray="6 4" />}
      <circle cx={x(history.length - 1)} cy={y(last.market)} r="4" fill="var(--teal)" />
      {hasCommittee && <circle cx={x(history.length - 1)} cy={y(last.consensus!)} r="4" fill="#e0a91c" />}
      {history.map((h, i) =>
        // Skip the label just before the last one so the two never overlap.
        (i % labelEvery === 0 && i < history.length - labelEvery / 2) || i === history.length - 1 ? (
          <text key={`${h.label}-${i}`} x={x(i)} y={H - 6} fontSize="10.5" fill="var(--muted)" textAnchor={i === history.length - 1 ? "end" : "middle"}>{h.label}</text>
        ) : null,
      )}
    </svg>
  );
}
