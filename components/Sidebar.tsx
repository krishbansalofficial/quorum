"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Bars, Book, Compass, Users } from "./Icons";
import { usePlan } from "./PlanProvider";
import { logOut } from "@/app/actions/account";

export function Sidebar({ engine }: { engine: string }) {
  const path = usePathname();
  const { user, pro, follows } = usePlan();
  const is = (p: string) => (p === "/" ? path === "/" || path.startsWith("/markets") : path.startsWith(p));

  return (
    <aside className="sidebar">
      <Link href="/" className="brand">
        <div className="brand-mark"><span /></div>
        <div>Market <em>Consensus</em></div>
      </Link>

      <div>
        <div className="nav-label">NAVIGATE</div>
        <nav className="nav">
          <Link href="/" className={is("/") ? "active" : ""}><Compass /> Discover</Link>
          <Link href="/following" className={is("/following") ? "active" : ""}>
            <Users /> Following
            <span className="pro-tag chip gold" style={{ fontSize: 9 }}>{pro ? follows.length : "PRO"}</span>
          </Link>
          <Link href="/calibration" className={is("/calibration") ? "active" : ""}><Bars /> Calibration</Link>
          <Link href="/how-it-works" className={is("/how-it-works") ? "active" : ""}><Book /> How it works</Link>
        </nav>
      </div>

      <div className="side-foot">
        <div className="plan-box">
          <div className="k">{user ? (pro ? "PRO PLAN" : "FREE PLAN") : "NOT LOGGED IN"}</div>
          <p>{pro ? "Your followed sources join every debate." : user ? "The four-specialist committee." : "Log in to follow sources and unlock Pro."}</p>
          {user ? (
            <form action={logOut} style={{ display: "flex", gap: 8, alignItems: "center", fontSize: 12.5 }}>
              <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", flex: 1 }} title={user.email}>{user.email}</span>
              <button className="link-u" type="submit" style={{ background: "none", border: 0, padding: 0, cursor: "pointer", color: "inherit" }}>Log out</button>
            </form>
          ) : (
            <Link href="/login" className="btn btn-dark" style={{ width: "100%", justifyContent: "center" }}>Log in</Link>
          )}
        </div>
        <div className="status"><span className="dot green" /> Analysis desk online · {engine}</div>
      </div>
    </aside>
  );
}
