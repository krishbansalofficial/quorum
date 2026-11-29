// Shown at once while the track record loads: checking every logged market's outcome can take a few seconds.
export default function Loading() {
  return (
    <div style={{ paddingTop: 44, maxWidth: 900 }} aria-busy="true">
      <div className="eyebrow">Track record</div>
      <h1 style={{ fontSize: "clamp(36px, 5vw, 56px)", marginTop: 10 }}>Calibration</h1>
      <p className="lede">Checking which logged markets have resolved…</p>
      <div className="stats" style={{ marginTop: 30 }}>
        {["Calls logged", "Resolved", "Committee Brier", "Crowd Brier"].map((k) => (
          <div key={k} className="stat"><div className="k">{k}</div><div className="v muted">…</div></div>
        ))}
      </div>
    </div>
  );
}
