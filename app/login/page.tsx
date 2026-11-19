"use client";

import { Suspense, useActionState, useState } from "react";
import { useSearchParams } from "next/navigation";
import { authenticate } from "@/app/actions/account";

export default function LoginPage() {
  // useSearchParams needs a Suspense boundary.
  return (
    <Suspense>
      <LoginForm />
    </Suspense>
  );
}

function LoginForm() {
  const [error, action, pending] = useActionState(authenticate, null);
  const next = useSearchParams().get("next") ?? "/following";
  // Controlled, because React resets uncontrolled fields after every form action: a typo'd password would wipe the email.
  const [email, setEmail] = useState("");

  return (
    <div style={{ paddingTop: 44, maxWidth: 440 }}>
      <h1 style={{ fontSize: "clamp(36px, 5vw, 52px)" }}>Log in</h1>
      <p className="lede">Your account keeps your followed sources and your plan.</p>
      <form action={action} className="card pad" style={{ marginTop: 24, display: "grid", gap: 12 }}>
        <input type="hidden" name="next" value={next} />
        <label className="search">
          <input name="email" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" required aria-label="Email" />
        </label>
        <label className="search">
          <input name="password" type="password" autoComplete="current-password" placeholder="Password (8+ characters)" minLength={8} required aria-label="Password" />
        </label>
        {error && <div className="err" role="alert">{error}</div>}
        <div style={{ display: "flex", gap: 10 }}>
          <button className="btn btn-dark" type="submit" name="intent" value="login" disabled={pending}>Log in</button>
          <button className="btn" type="submit" name="intent" value="signup" disabled={pending}>Create account</button>
        </div>
      </form>
    </div>
  );
}
