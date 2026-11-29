"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Bars, Book, Compass, Users } from "./Icons";
import { usePlan } from "./PlanProvider";
import { logOut } from "@/app/actions/account";

// Each agent's curve, colour (lib/agents.ts: Gilbert, Ida, Barbara, Glenn) and end point, as in brand/icon.svg.
const CONVERGENCE: [string, string, number, number][] = [
  ["M18 22 Q 44 30 60 60", "#b5489a", 18, 22],
  ["M102 22 Q 76 30 60 60", "#c2552a", 102, 22],
  ["M18 98 Q 44 90 60 60", "#1f6f7a", 18, 98],
  ["M102 98 Q 76 90 60 60", "#4a4466", 102, 98],
];

export function Sidebar({ engine }: { engine: string }) {
  const path = usePathname();
  const { user, pro, follows } = usePlan();
  const is = (p: string) => (p === "/" ? path === "/" || path.startsWith("/markets") : path.startsWith(p));

  return (
    <aside className="sidebar">
      <Link href="/" className="brand">
        {/* The Convergence mark (brand/icon.svg): the four agents' lines meeting in one gold call. */}
        <div className="brand-mark" aria-hidden="true">
          <svg viewBox="0 0 120 120" width="32" height="32">
            {CONVERGENCE.map(([d, color, x, y]) => (
              <g key={color}>
                <path d={d} fill="none" stroke={color} strokeWidth="7" strokeLinecap="round" />
                <circle cx={x} cy={y} r="9" fill={color} />
              </g>
            ))}
            <circle cx="60" cy="60" r="19" fill="#f5c84c" stroke="#2b2540" strokeWidth="5" />
          </svg>
        </div>
        <span className="brand-name">Quorum</span>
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
        <div className="status"><span className="dot green" /> Agents: {engine}</div>
      </div>
    </aside>
  );
}
