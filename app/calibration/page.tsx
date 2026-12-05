import Link from "next/link";
import MlResults from "@/components/MlResults";
import { AGENTS } from "@/lib/agents";
import { calibrationReport, PRIOR_STRENGTH } from "@/lib/calibration";
import type { AgentId } from "@/lib/types";

export const dynamic = "force-dynamic"; // the call log changes after every live debate

const pct = (p: number) => `${Math.round(p * 100)}%`;
const fmt = (b: number | null) => (b === null ? "—" : b.toFixed(3));
const day = (iso: string) => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });

export default async function CalibrationPage() {
  const r = await calibrationReport().catch((err) => {
    console.error("[calibration] report failed:", err);
    return null;
  });
  if (!r) {
    return (
      <div style={{ paddingTop: 44, maxWidth: 900 }}>
        <div className="eyebrow">Track record</div>
        <h1 style={{ fontSize: "clamp(36px, 5vw, 56px)", marginTop: 10 }}>Calibration</h1>
        <div className="card pad" style={{ marginTop: 24 }}>
          <b>The track record isn&apos;t available right now.</b>
          <p className="muted" style={{ margin: "6px 0 0" }}>
            {process.env.DATABASE_URL
              ? "The database didn't respond. Try again in a minute."
              : "This copy of the app has no database connected (DATABASE_URL), so no committee calls are logged here."}
          </p>
        </div>
      </div>
    );
  }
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
        Our forward test: we debate live markets before they resolve and log each call next to the crowd&apos;s price at that
        moment. When the market resolves, both are scored with the Brier score: the average squared gap between the forecast
        and what happened. Lower is better; always guessing 50% scores 0.250. Each market is scored once, on its first call.
        Debates that visitors run are saved on each market&apos;s page but not scored here, so nobody can pick which call counts.
      </p>

      <div className="stats" style={{ marginTop: 30 }}>
        <div className="stat"><div className="k">Official calls</div><div className="v">{r.calls}</div></div>
        <div className="stat"><div className="k">Resolved</div><div className="v">{r.resolved.length}</div></div>
        <div className="stat"><div className="k">Committee Brier</div><div className="v">{fmt(r.committeeBrier)}</div></div>
        <div className="stat"><div className="k">Crowd Brier</div><div className="v">{fmt(r.crowdBrier)}</div></div>
      </div>
      {verdict && <p style={{ marginTop: 14, fontWeight: 600 }}>{verdict} ({r.resolved.length} resolved call{r.resolved.length === 1 ? "" : "s"}.)</p>}

      <h2 style={{ fontSize: 26, marginTop: 36 }}>Does the debate help?</h2>
      <p className="muted" style={{ marginTop: 6 }}>
        The same resolved calls, scored different ways. If arguing helps, the committee and the revised numbers should beat
        the plain average of the four opening reads.
      </p>
      {r.ablation.calls === 0 ? (
        <p className="muted" style={{ margin: 0 }}>No resolved call has per-agent numbers yet.</p>
      ) : (
        <div className="stats" style={{ marginTop: 14 }}>
          <div className="stat"><div className="k">Average of openings</div><div className="v">{fmt(r.ablation.openingMean)}</div></div>
          <div className="stat"><div className="k">Average after debate</div><div className="v">{fmt(r.ablation.revisedMean)}</div></div>
          <div className="stat"><div className="k">Weighted committee</div><div className="v">{fmt(r.ablation.committee)}</div></div>
          <div className="stat"><div className="k">Crowd</div><div className="v">{fmt(r.ablation.crowd)}</div></div>
          {Object.entries(r.ablation.perAgent).map(([id, b]) => (
<div key={id} className="stat"><div className="k">{AGENTS[id as AgentId].name} alone</div><div className="v">{fmt(b)}</div></div>          ))}
        </div>
      )}
      {r.ablation.calls > 0 && <p className="muted" style={{ fontSize: 12.5 }}>{r.ablation.calls} resolved call{r.ablation.calls === 1 ? "" : "s"} with per-agent numbers.</p>}

      <h2 style={{ fontSize: 26, marginTop: 36 }}>Who gets the most say</h2>
      <p className="muted" style={{ marginTop: 6 }}>
        Live debates weight each specialist by their track record: the more accurate they&apos;ve been on resolved markets,
        the more their number counts. The starting weights count as {PRIOR_STRENGTH} resolved markets, so a few lucky
        calls can&apos;t swing them.
      </p>
      <div className="stats" style={{ marginTop: 14 }}>
        {Object.entries(r.weights.used).map(([id, w]) => (
          <div key={id} className="stat">
            <div className="k">{AGENTS[id as AgentId].name}</div>
            <div className="v">{pct(w)}</div>
            <div className="muted" style={{ fontSize: 12 }}>
              started at {pct(r.weights.prior[id])}
              {r.weights.fromRecord && <> · record alone says {pct(r.weights.fromRecord[id])}</>}
            </div>
          </div>
        ))}
      </div>
      <p className="muted" style={{ fontSize: 12.5 }}>
        {r.weights.n === 0 ? "No resolved call has per-agent numbers yet, so these are the starting weights." : `Learned from ${r.weights.n} resolved call${r.weights.n === 1 ? "" : "s"}.`}
      </p>

      <h2 style={{ fontSize: 26, marginTop: 36 }}>How much the crowd counts</h2>
      <p className="muted" style={{ marginTop: 6 }}>
        The specialists&apos; pooled call is combined with the crowd&apos;s price in log-odds. The crowd started with {pct(r.crowd.prior)} of
        the weight; the record moves it toward whichever scores better, with the start counting as {PRIOR_STRENGTH} resolved markets.
      </p>
      <div className="stats" style={{ marginTop: 14 }}>
        <div className="stat"><div className="k">Crowd&apos;s weight now</div><div className="v">{pct(r.crowd.used)}</div></div>
        <div className="stat"><div className="k">Record alone says</div><div className="v">{r.crowd.fromRecord === null ? "—" : pct(r.crowd.fromRecord)}</div></div>
        <div className="stat"><div className="k">Resolved markets</div><div className="v">{r.crowd.n}</div></div>
      </div>

      <MlResults />

      <h2 style={{ fontSize: 26, marginTop: 36 }}>By method version</h2>
      <p className="muted" style={{ marginTop: 6 }}>Calls made with different maths are scored separately, so a change in method can be judged on its own results.</p>
      <div className="src-list" style={{ marginTop: 14 }}>
        {r.byMethod.map((m) => (
          <div key={m.method} className="src-item" style={{ display: "block" }}>
            <b style={{ fontFamily: "var(--mono)" }}>{m.method}</b>
            <div className="muted" style={{ fontSize: 13 }}>
              {m.resolved} resolved · committee Brier {fmt(m.committeeBrier)} · crowd Brier {fmt(m.crowdBrier)}
            </div>
          </div>
        ))}
      </div>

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
            No forward-test calls yet. They&apos;re logged by <code>npm run forward-test</code> and by admin accounts.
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
