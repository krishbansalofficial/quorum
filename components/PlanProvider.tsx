"use client";

import { createContext, useCallback, useContext, useState } from "react";
import { follow, unfollow } from "@/app/actions/account";
import type { FollowedSource } from "@/lib/types";

// Account state from the server (lib/auth.ts), loaded once in the root layout.
// Follows are saved to the database; the server re-checks Pro on every change.

export interface Account {
  email: string;
  pro: boolean;
}

interface PlanState {
  user: Account | null;
  pro: boolean;
  /** Whether subreddits can be followed (only with Reddit OAuth configured on the server). */
  redditEnabled: boolean;
  follows: FollowedSource[];
  /** Returns an error message, or null when the source was added. */
  addFollow: (raw: string) => Promise<string | null>;
  removeFollow: (id: string) => void;
}

const Ctx = createContext<PlanState | null>(null);

export function PlanProvider({
  user,
  initialFollows,
  redditEnabled,
  children,
}: {
  user: Account | null;
  initialFollows: FollowedSource[];
  redditEnabled: boolean;
  children: React.ReactNode;
}) {
  const [follows, setFollows] = useState(initialFollows);

  const addFollow = useCallback(async (raw: string) => {
    const res = await follow(raw);
    if (res.source) setFollows((prev) => [...prev, res.source!]);
    return res.error ?? null;
  }, []);

  const removeFollow = useCallback((id: string) => {
    setFollows((prev) => prev.filter((f) => f.id !== id));
    unfollow(id).catch((err) => console.error("[follows] unfollow failed:", err));
  }, []);

  return (
    <Ctx.Provider value={{ user, pro: !!user?.pro, redditEnabled, follows, addFollow, removeFollow }}>{children}</Ctx.Provider>
  );
}

export function usePlan() {
  const c = useContext(Ctx);
  if (!c) throw new Error("usePlan must be used inside PlanProvider");
  return c;
}
