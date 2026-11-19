"use client";

import Link from "next/link";
import { useActionState, useState } from "react";
import { redeemPro } from "@/app/actions/account";
import { Arrow, Check, Plus, Star, Users, X } from "@/components/Icons";
import { usePlan } from "@/components/PlanProvider";
import { MARKETS } from "@/lib/markets";
import { postsForFollows, SUGGESTED_SOURCES } from "@/lib/sources";
import type { SourcePlatform } from "@/lib/types";

function SourceIcon({ platform }: { platform: SourcePlatform }) {
  return <span className={`ic ${platform}`}>{platform === "substack" ? "S" : "r/"}</span>;
}

const PLATFORM_LABEL: Record<SourcePlatform, string> = { reddit: "Reddit community", substack: "Substack newsletter" };

export default function FollowingPage() {
  const { user, pro, follows, addFollow, removeFollow } = usePlan();
  const [input, setInput] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);

  if (!pro) return <Upsell loggedIn={!!user} />;

  const add = async (raw: string) => {
    setBusy(true);
    const error = await addFollow(raw).catch(() => "Couldn't save that. Try again.");
    setBusy(false);
    setErr(error ?? "");
    if (!error) setInput("");
  };

  const posts = postsForFollows(follows);
  const marketsMentioned = MARKETS.filter((m) => posts.some((p) => p.marketIds.includes(m.id)));
  const suggestions = SUGGESTED_SOURCES.filter((s) => !follows.some((f) => f.id.toLowerCase() === s.id.toLowerCase()));

  return (
    <div style={{ paddingTop: 44 }}>
      <span className="chip gold" style={{ display: "inline-flex", gap: 6, alignItems: "center" }}><Star size={12} /> Pro</span>
      <h1 style={{ fontSize: "clamp(36px, 5vw, 56px)", marginTop: 14 }}>Following</h1>
      <p className="lede">
        Follow the Reddit communities and Substack newsletters you already trust. Scout reads them and argues their case
        inside every committee debate — so the consensus reflects <i>your</i> information diet, not just ours.
      </p>

      <div className="grid-2" style={{ marginTop: 30, alignItems: "start" }}>
        <div className="card pad">
          <div className="eyebrow dim">Your sources</div>
          <h3 style={{ fontSize: 22, margin: "4px 0 14px" }}>Add a subreddit or newsletter</h3>
          <form className="add-row" onSubmit={(e) => { e.preventDefault(); add(input); }}>
            <label className="search">
              <input placeholder="r/Economics or natesilver.net" value={input} onChange={(e) => setInput(e.target.value)} />
            </label>
            <button className="btn btn-dark" type="submit" disabled={busy}><Plus size={14} /> Follow</button>
          </form>
          {err && <div className="err">{err}</div>}

          <div className="src-list" style={{ marginTop: 18 }}>
            {follows.length === 0 && <p className="muted" style={{ margin: 0 }}>You aren&apos;t following anyone yet. Try a suggestion below.</p>}
            {follows.map((f) => (
              <div key={f.id} className="src-item">
                <SourceIcon platform={f.platform} />
                <div>
                  <b>{f.handle}</b>
                  <div className="muted" style={{ fontSize: 12.5 }}>
                    {PLATFORM_LABEL[f.platform]} · live posts on live markets
                  </div>
                </div>
                <button className="x-btn" aria-label={`Unfollow ${f.handle}`} onClick={() => removeFollow(f.id)}><X size={15} /></button>
              </div>
            ))}
          </div>

          {suggestions.length > 0 && (
            <>
              <div className="eyebrow dim" style={{ marginTop: 22, marginBottom: 10 }}>Suggested</div>
              <div className="suggest">
                {suggestions.map((s) => (
                  <button key={s.id} onClick={() => add(s.handle)} disabled={busy} title={s.blurb}><Plus size={12} /> {s.handle}</button>
                ))}
              </div>
            </>
          )}
        </div>

        <div className="card pad">
          <div className="eyebrow dim">Where they&apos;re weighing in</div>
          <h3 style={{ fontSize: 22, margin: "4px 0 14px" }}>Markets your sources are discussing</h3>
          {marketsMentioned.length === 0 && (
            <p className="muted" style={{ margin: 0 }}>Follow a few sources and the markets they talk about will show up here.</p>
          )}
          <div className="src-list">
            {marketsMentioned.map((m) => {
              const ps = posts.filter((p) => p.marketIds.includes(m.id));
              const yes = ps.filter((p) => p.stance === "yes").length;
              const no = ps.filter((p) => p.stance === "no").length;
              return (
                <Link key={m.id} href={`/markets/${m.id}`} className="src-item" style={{ alignItems: "flex-start" }}>
                  <div style={{ flex: 1 }}>
                    <b style={{ fontFamily: "var(--serif)", fontSize: 16 }}>{m.question}</b>
                    <div className="muted" style={{ fontSize: 12.5, marginTop: 2 }}>
                      {ps.length} post{ps.length > 1 ? "s" : ""} · {yes} lean yes · {no} lean no · crowd {Math.round(m.marketProb * 100)}%
                    </div>
                  </div>
                  <Arrow size={15} />
                </Link>
              );
            })}
          </div>
        </div>
      </div>

      {posts.length > 0 && (
        <section style={{ marginTop: 30 }}>
          <div className="eyebrow">From your sources</div>
          <h2 className="section-title" style={{ fontSize: 28, marginBottom: 14 }}>What Scout is reading</h2>
          <div className="card pad">
            {posts.map((p) => {
              const m = MARKETS.find((x) => x.id === p.marketIds[0])!;
              return (
                <div key={p.text} className="post" style={{ marginTop: 0, marginBottom: 10 }}>
                  <div className="src">
                    <b>{p.author}</b> in {p.sourceId.split(":")[1]} · {p.ago} · {p.engagement}
                    <span className={`chip ${p.stance === "no" ? "" : "gold"}`} style={{ marginLeft: "auto", fontSize: 9 }}>leans {p.stance}</span>
                  </div>
                  {p.text}
                  <div style={{ marginTop: 6 }}>
                    <Link href={`/markets/${m.id}`} className="link-u" style={{ fontSize: 12.5 }}>{m.question} →</Link>
                  </div>
                </div>
              );
            })}
            <p className="muted" style={{ fontSize: 12.5, margin: "6px 0 0" }}>
              Demo dataset: sample posts from fictional users, used on the demo markets. On live markets,
              Scout reads real recent posts from the subreddits and Substack newsletters you follow.
            </p>
          </div>
        </section>
      )}
    </div>
  );
}

function Upsell({ loggedIn }: { loggedIn: boolean }) {
  const [codeError, redeem, redeeming] = useActionState(redeemPro, null);
  return (
    <div style={{ paddingTop: 44 }}>
      <span className="chip gold" style={{ display: "inline-flex", gap: 6, alignItems: "center" }}><Star size={12} /> Pro feature</span>
      <h1 className="display" style={{ fontSize: "clamp(40px, 6vw, 68px)", marginTop: 16 }}>
        Your sources,<br /><span className="accent">in the room.</span>
      </h1>
      <p className="lede" style={{ marginTop: 18 }}>
        You already have people you trust — a subreddit that nails election calls, an account that reads the Fed better than anyone.
        Pro lets you follow them, and a fifth specialist argues their case in every debate.
      </p>
      <div className="grid-2" style={{ marginTop: 34, maxWidth: 860 }}>
        <div className="tier">
          <div className="eyebrow dim">Free</div>
          <div className="price">$0</div>
          <ul>
            {["Every market, every debate", "4-specialist committee", "Weighted consensus + confidence"].map((t) => (
              <li key={t}><Check size={16} /> {t}</li>
            ))}
          </ul>
        </div>
        <div className="tier pro">
          <div className="eyebrow" style={{ color: "var(--gold)" }}>Pro</div>
          <div className="price">$8<span style={{ fontSize: 15, fontWeight: 500 }}>/mo</span></div>
          <ul>
            {[
              "Follow subreddits and Substack newsletters",
              "Scout joins every debate with your sources",
              "See the call with vs. without your sources",
              "Feed of markets your sources are discussing",
            ].map((t) => (
              <li key={t}><Check size={16} /> {t}</li>
            ))}
          </ul>
          {loggedIn ? (
            <form action={redeem} className="add-row" style={{ marginTop: 20 }}>
              <label className="search" style={{ minWidth: 0 }}>
                <input name="code" placeholder="Pro code" aria-label="Pro code" required />
              </label>
              <button className="btn btn-gold" type="submit" disabled={redeeming}><Users size={15} /> Unlock Pro</button>
            </form>
          ) : (
            <Link href="/login?next=/following" className="btn btn-gold" style={{ marginTop: 20 }}>
              <Users size={15} /> Log in to get Pro
            </Link>
          )}
          {codeError && <div className="err" role="alert">{codeError}</div>}
        </div>
      </div>
    </div>
  );
}
