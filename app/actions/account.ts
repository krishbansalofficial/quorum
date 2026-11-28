"use server";

import { timingSafeEqual } from "node:crypto";
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import * as auth from "@/lib/auth";
import { latestBlueskyPost } from "@/lib/bluesky";
import { clientIp, overLimit } from "@/lib/ratelimit";
import { redditEnabled } from "@/lib/reddit";
import { parseHandle } from "@/lib/sources";
import { latestSubstackPost } from "@/lib/substack";
import type { FollowedSource } from "@/lib/types";

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Login form: the submit button's `intent` picks log in or sign up. Returns an error message for the form. */
export async function authenticate(_prev: string | null, form: FormData): Promise<string | null> {
  if (!auth.accountsEnabled()) return "Accounts need a database (DATABASE_URL).";
  const email = String(form.get("email") ?? "").trim().toLowerCase();
  const password = String(form.get("password") ?? "");
  // Length first: the regex backtracks quadratically on long input.
  if (email.length > 254 || !EMAIL.test(email)) return "Enter a valid email.";
  if (password.length < 8 || password.length > 200) return "Passwords are 8 to 200 characters.";
  const signup = form.get("intent") === "signup";
  let error: string | null;
  try {
    // Per IP stops guessing in bulk; per email stops a botnet guessing one account's password.
    const ip = clientIp(await headers());
    if (
      (await overLimit("auth-ip", ip, 20, 15)) ||
      (signup ? await overLimit("signup-ip", ip, 5, 60) : await overLimit("login-email", email, 10, 15))
    ) {
      return "Too many attempts. Wait 15 minutes and try again.";
    }
    error = signup ? await auth.signUp(email, password) : await auth.logIn(email, password);
  } catch (err) {
    console.error("[auth] login/signup failed:", err);
    return "Accounts are unavailable right now. Try again later.";
  }
  if (error) return error;
  redirect(safeNext(String(form.get("next") ?? "")));
}

/** Same-site path to land on after login. "//evil.com" and "/\evil.com" resolve off-site, so they fall back. */
function safeNext(next: string): string {
  const base = "http://site.invalid";
  const url = new URL(next || "/following", base);
  // "/.//evil.com" stays on-origin but normalizes to "//evil.com", so collapse leading slashes too.
  return url.origin === base ? "/" + url.pathname.replace(/^\/+/, "") + url.search : "/following";
}

export async function logOut() {
  await auth.logOut();
  revalidatePath("/", "layout");
}

/** Unlocks Pro with the shared code in PRO_CODE (no payments yet). */
export async function redeemPro(_prev: string | null, form: FormData): Promise<string | null> {
  const user = await auth.currentUser();
  if (!user) return "Log in first.";
  if (await overLimit("pro-code", `user:${user.id}`, 5, 60)) return "Too many tries. Wait an hour and try again.";
  const expected = process.env.PRO_CODE;
  const given = Buffer.from(String(form.get("code") ?? "").trim());
  if (!expected || given.length !== expected.length || !timingSafeEqual(given, Buffer.from(expected))) return "That code isn't valid.";
  await auth.grantPro(user.id);
  revalidatePath("/", "layout");
  return null;
}

/** Adds a source for the logged-in Pro user. The handle is re-parsed here: the browser's copy isn't trusted. */
export async function follow(raw: string): Promise<{ error?: string; source?: FollowedSource }> {
  const user = await auth.currentUser();
  if (!user?.pro) return { error: "Following is a Pro feature." };
  const source = parseHandle(String(raw).slice(0, 300));
  if (!source || (source.platform === "reddit" && !redditEnabled)) {
    return { error: "Enter a newsletter like natesilver.net or a Bluesky account like @apnews.com." };
  }
  const error = await auth.addFollow(user.id, source);
  if (error) return { error };
  return { source: { ...source, id: source.id.toLowerCase() } };
}

export async function unfollow(sourceId: string) {
  const user = await auth.currentUser();
  if (user) await auth.removeFollow(user.id, String(sourceId));
}

export type SourcePreview = { title: string; ago: string } | null;

/**
 * The latest post from each of the user's own follows, keyed by source id. Doubles as a check that the
 * source can actually be read: null means Scout won't get anything from it. Feeds are cached, so this is cheap.
 */
export async function previewSources(): Promise<Record<string, SourcePreview>> {
  const user = await auth.currentUser();
  if (!user?.pro) return {};
  const follows = await auth.getFollows(user.id);
  const entries = await Promise.all(
    follows.map(async (f): Promise<[string, SourcePreview]> => {
      const latest =
        f.platform === "substack" ? await latestSubstackPost(f.handle)
        : f.platform === "bluesky" ? await latestBlueskyPost(f.handle)
        : null;
      return [f.id, latest];
    }),
  );
  return Object.fromEntries(entries);
}
