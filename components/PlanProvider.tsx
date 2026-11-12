"use client";

import { createContext, useCallback, useContext, useEffect, useState } from "react";
import type { FollowedSource } from "@/lib/types";

// Demo-only account state, kept in the browser. A real build would store this
// per user behind auth + billing.

interface PlanState {
  pro: boolean;
  setPro: (v: boolean) => void;
  follows: FollowedSource[];
  addFollow: (s: FollowedSource) => boolean;
  removeFollow: (id: string) => void;
  ready: boolean;
}

const Ctx = createContext<PlanState | null>(null);
const KEY = "mc-plan-v1";

export function PlanProvider({ children }: { children: React.ReactNode }) {
  const [pro, setProState] = useState(false);
  const [follows, setFollows] = useState<FollowedSource[]>([]);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    try {
      const raw = localStorage.getItem(KEY);
      if (raw) {
        const s = JSON.parse(raw);
        setProState(!!s.pro);
        // Drops X follows saved by older versions; only subreddits and newsletters are supported.
        setFollows(Array.isArray(s.follows) ? s.follows.filter((f: FollowedSource) => f?.platform === "reddit" || f?.platform === "substack") : []);
      }
    } catch {}
    setReady(true);
  }, []);

  useEffect(() => {
    if (!ready) return;
    try {
      localStorage.setItem(KEY, JSON.stringify({ pro, follows }));
    } catch {}
  }, [pro, follows, ready]);

  const addFollow = useCallback(
    (s: FollowedSource) => {
      if (follows.some((f) => f.id.toLowerCase() === s.id.toLowerCase())) return false;
      setFollows((prev) => [...prev, s]);
      return true;
    },
    [follows],
  );
  const removeFollow = useCallback((id: string) => setFollows((prev) => prev.filter((f) => f.id !== id)), []);

  return (
    <Ctx.Provider value={{ pro, setPro: setProState, follows, addFollow, removeFollow, ready }}>{children}</Ctx.Provider>
  );
}

export function usePlan() {
  const c = useContext(Ctx);
  if (!c) throw new Error("usePlan must be used inside PlanProvider");
  return c;
}
