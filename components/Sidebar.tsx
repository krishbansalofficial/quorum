"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Bars, Book, Compass, Users } from "./Icons";
import { usePlan } from "./PlanProvider";

export function Sidebar({ engine }: { engine: string }) {
  const path = usePathname();
  const { pro, setPro, follows } = usePlan();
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
          <div className="k">DEMO PLAN</div>
          <p>{pro ? "Pro: your followed sources join every debate." : "Free: the four-specialist committee."}</p>
          <div className="toggle">
            <button className={!pro ? "on" : ""} onClick={() => setPro(false)}>Free</button>
            <button className={pro ? "on" : ""} onClick={() => setPro(true)}>Pro</button>
          </div>
        </div>
        <div className="status"><span className="dot green" /> Analysis desk online · {engine}</div>
      </div>
    </aside>
  );
}
