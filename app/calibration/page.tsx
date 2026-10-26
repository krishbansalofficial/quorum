import Link from "next/link";
import { calibrationReport } from "@/lib/calibration";

export const dynamic = "force-dynamic"; // the call log changes after every live debate

const pct = (p: number) => `${Math.round(p * 100)}%`;
const fmt = (b: number | null) => (b === null ? "—" : b.toFixed(3));
const day = (iso: string) => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });

export default async function CalibrationPage() {
  const r = await calibrationReport();
  const verdict =
    r.committeeBrier === null || r.crowdBrier === null
      ? null
      : r.committeeBrier < r.crowdBrier
        ? "The committee has been more accurate than the crowd so far."
        : r.committeeBrier > r.crowdBrier
          ? "The crowd has been more accurate than the committee so far."
          : "The committee and the crowd are tied so far.";

  return (
    <div style={{ paddingTop: 44, maxWidth: 900 }}>
      <div className="eyebrow">Track record</div>
      <h1 style={{ fontSize: "clamp(36px, 5vw, 56px)", marginTop: 10 }}>Calibration</h1>
      <p className="lede">
        Every committee call on a live market is logged next to the crowd&apos;s price at that moment. When the market
        resolves, both are scored with the Brier score: the average squared gap between the forecast and what happened.
        Lower is better; always guessing 50% scores 0.250.
      </p>

      <div className="stats" style={{ marginTop: 30 }}>
        <div className="stat"><div className="k">Calls logged</div><div className="v">{r.calls}</div></div>
        <div className="stat"><div className="k">Resolved</div><div className="v">{r.resolved.length}</div></div>
        <div className="stat"><div className="k">Committee Brier</div><div className="v">{fmt(r.committeeBrier)}</div></div>
        <div className="stat"><div className="k">Crowd Brier</div><div className="v">{fmt(r.crowdBrier)}</div></div>
      </div>
      {verdict && <p style={{ marginTop: 14, fontWeight: 600 }}>{verdict} ({r.resolved.length} resolved call{r.resolved.length === 1 ? "" : "s"}.)</p>}

      <h2 style={{ fontSize: 26, marginTop: 36 }}>Resolved</h2>
      <div className="src-list" style={{ marginTop: 14 }}>
        {r.resolved.length === 0 && <p className="muted" style={{ margin: 0 }}>No logged market has resolved yet. Scores appear here once one does.</p>}
        {r.resolved.map((c) => (
          <div key={c.id + c.at} className="src-item" style={{ display: "block" }}>
            <b>{c.question}</b>
            <div className="muted" style={{ fontSize: 13 }}>
              {c.platform} · called {day(c.at)} · committee {pct(c.committee)} · crowd {pct(c.crowd)} · resolved{" "}
              <b style={{ color: c.outcome ? "var(--teal)" : "var(--red)" }}>{c.outcome ? "YES" : "NO"}</b>
            </div>
          </div>
        ))}
      </div>

      <h2 style={{ fontSize: 26, marginTop: 36 }}>Waiting to resolve</h2>
      <div className="src-list" style={{ marginTop: 14 }}>
        {r.pending.length === 0 && (
          <p className="muted" style={{ margin: 0 }}>
            Nothing logged yet. Open a <Link href="/" className="link-u">live market</Link> and convene the committee to log a call.
          </p>
        )}
        {r.pending.map((c) => (
          <Link key={c.id + c.at} href={`/markets/${c.id}`} className="src-item" style={{ display: "block" }}>
            <b>{c.question}</b>
            <div className="muted" style={{ fontSize: 13 }}>
              {c.platform} · called {day(c.at)} · committee {pct(c.committee)} · crowd {pct(c.crowd)}
            </div>
          </Link>
        ))}
      </div>
    </div>
  );
}
