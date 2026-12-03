"use client";

import Link from "next/link";
import { useActionState, useEffect, useState } from "react";
import { previewSources, redeemPro, type SourcePreview } from "@/app/actions/account";
import { Check, Plus, Star, Users, X } from "@/components/Icons";
import { usePlan } from "@/components/PlanProvider";
import { SUGGESTED_SOURCES, sourceInput, type SourceTopic } from "@/lib/sources";
import type { SourcePlatform } from "@/lib/types";

const GLYPH: Record<SourcePlatform, string> = { substack: "S", bluesky: "B", reddit: "r/" };
const PLATFORM_LABEL: Record<SourcePlatform, string> = { substack: "Substack newsletter", bluesky: "Bluesky account", reddit: "Reddit community" };
const TOPICS: SourceTopic[] = ["Elections & politics", "Economy & markets", "World", "Forecasting"];

function SourceIcon({ platform }: { platform: SourcePlatform }) {
  return <span className={`ic ${platform}`}>{GLYPH[platform]}</span>;
}

export default function FollowingPage() {
  const { user, pro, redditEnabled, follows, addFollow, removeFollow } = usePlan();
  const [input, setInput] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  // undefined while loading; a source maps to null when it couldn't be read.
  const [previews, setPreviews] = useState<Record<string, SourcePreview> | undefined>();

  useEffect(() => {
    if (!pro) return;
    let current = true;
    previewSources().then((p) => current && setPreviews(p)).catch(() => current && setPreviews({}));
    return () => {
      current = false;
    };
  }, [pro, follows.length]);

  if (!pro) return <Upsell loggedIn={!!user} />;

  const add = async (raw: string) => {
    setBusy(true);
    const error = await addFollow(raw).catch(() => "Couldn't save that. Try again.");
    setBusy(false);
    setErr(error ?? "");
    if (!error) setInput("");
  };

  const followed = new Set(follows.map((f) => f.id.toLowerCase()));
  const suggestions = SUGGESTED_SOURCES.filter((s) => !followed.has(s.id.toLowerCase()) && (redditEnabled || s.platform !== "reddit"));

  return (
    <div style={{ paddingTop: 44 }}>
      <span className="chip gold" style={{ display: "inline-flex", gap: 6, alignItems: "center" }}><Star size={12} /> Pro</span>
      <h1 style={{ fontSize: "clamp(36px, 5vw, 56px)", marginTop: 14 }}>Following</h1>
      <p className="lede">
        Follow the newsletters and Bluesky accounts you already trust. When you convene the committee on a live market,
        Scout reads what they&apos;ve posted about it and argues their case, so the call reflects <i>your</i> information diet.
      </p>

      <div className="grid-2" style={{ marginTop: 30, alignItems: "start" }}>
        <div className="card pad">
          <div className="eyebrow dim">Your sources</div>
          <h3 style={{ fontSize: 22, margin: "4px 0 14px" }}>Add a newsletter or Bluesky account</h3>
          <form className="add-row" onSubmit={(e) => { e.preventDefault(); add(input); }}>
            <label className="search">
              <input
                placeholder={redditEnabled ? "natesilver.net, @apnews.com or r/Economics" : "natesilver.net or @apnews.com"}
                value={input}
                onChange={(e) => setInput(e.target.value)}
              />
            </label>
            <button className="btn btn-dark" type="submit" disabled={busy}><Plus size={14} /> Follow</button>
          </form>
          {err && <div className="err">{err}</div>}

          <div className="src-list" style={{ marginTop: 18 }}>
            {follows.length === 0 && <p className="muted" style={{ margin: 0 }}>You aren&apos;t following anyone yet. Pick a few suggestions to start.</p>}
            {follows.map((f) => {
              const preview = previews?.[f.id];
              return (
                <div key={f.id} className="src-item" style={{ alignItems: "flex-start" }}>
                  <SourceIcon platform={f.platform} />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <b>{f.handle}</b>
                    <div className="muted" style={{ fontSize: 12.5 }}>
                      {PLATFORM_LABEL[f.platform]}
                      {previews === undefined ? " · checking…" : preview?.ago ? ` · last post ${preview.ago} ago` : ""}
                    </div>
                    {previews !== undefined &&
                      (preview ? (
                        <div style={{ fontSize: 13, marginTop: 4, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={preview.title}>
                          {preview.title}
                        </div>
                      ) : (
                        <div className="err" style={{ marginTop: 4 }}>Couldn&apos;t read this source, so Scout won&apos;t get anything from it.</div>
                      ))}
                  </div>
                  <button className="x-btn" aria-label={`Unfollow ${f.handle}`} onClick={() => removeFollow(f.id)}><X size={15} /></button>
                </div>
              );
            })}
          </div>
        </div>

        <div className="card pad">
          <div className="eyebrow dim">Suggested</div>
          <h3 style={{ fontSize: 22, margin: "4px 0 6px" }}>Analysts and outlets worth following</h3>
          <p className="muted" style={{ margin: "0 0 14px", fontSize: 13.5 }}>
            Real, public and active. Scout only cites posts that bear on the market you&apos;re debating.
          </p>
          {suggestions.length === 0 && <p className="muted" style={{ margin: 0 }}>You follow every suggestion.</p>}
          {TOPICS.map((topic) => {
            const group = suggestions.filter((s) => s.topic === topic);
            if (!group.length) return null;
            return (
              <div key={topic} style={{ marginBottom: 14 }}>
                <div className="eyebrow dim" style={{ marginBottom: 8 }}>{topic}</div>
                <div className="src-list">
                  {group.map((s) => {
                    const [name, ...rest] = s.blurb.split(":");
                    return (
                      <button
                        key={s.id}
                        className="src-item"
                        onClick={() => add(sourceInput(s))}
                        disabled={busy}
                        style={{ width: "100%", textAlign: "left", cursor: "pointer", font: "inherit", color: "inherit" }}
                      >
                        <SourceIcon platform={s.platform} />
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <b>{name}</b>
                          <div className="muted" style={{ fontSize: 12.5 }}>{rest.length ? rest.join(":").trim() : s.handle}</div>
                        </div>
                        <Plus size={15} />
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      </div>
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
        You already have people you trust: a newsletter that nails election calls, an analyst who reads the Fed better than anyone.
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
              "Follow newsletters and Bluesky accounts",
              "Scout joins every debate with your sources",
              "See the call with vs. without your sources",
              "See each source's latest post as you follow it",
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
