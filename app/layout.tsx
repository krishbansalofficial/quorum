import type { Metadata } from "next";
import Link from "next/link";
import "./globals.css";
import { Pulse } from "@/components/Icons";
import { PlanProvider } from "@/components/PlanProvider";
import { Sidebar } from "@/components/Sidebar";
import { currentUser, getFollows } from "@/lib/auth";
import { provider } from "@/lib/llm";
import { redditEnabled } from "@/lib/reddit";

export const metadata: Metadata = {
  title: "Market Consensus",
  description: "A committee of AI specialists debates prediction markets so you don't have to.",
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const user = await currentUser();
  const follows = user?.pro ? await getFollows(user.id).catch(() => []) : [];
  return (
    <html lang="en">
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="" />
        <link
          rel="stylesheet"
          href="https://fonts.googleapis.com/css2?family=DM+Sans:opsz,wght@9..40,400;9..40,500;9..40,600;9..40,700&family=Fraunces:opsz,wght@9..144,500;9..144,600;9..144,700&family=JetBrains+Mono:wght@400;600&display=swap"
        />
      </head>
      <body>
        {/* Keyed by account so logging in or out resets client state. */}
        <PlanProvider key={user?.email ?? "anon"} user={user && { email: user.email, pro: user.pro }} initialFollows={follows} redditEnabled={redditEnabled}>
          <div className="shell">
            <Sidebar engine={provider === "anthropic" ? "Claude agents" : "mock engine"} />
            <div className="main">
              <div className="container">
                <div className="topbar">
                  <span style={{ display: "inline-flex", gap: 8, alignItems: "center" }}>
                    <span style={{ color: "var(--teal)" }}><Pulse /></span> Editorial analysis for a moving world
                  </span>
                  <span style={{ display: "inline-flex", gap: 14, alignItems: "center" }}>
                    <span className="demo-pill">LIVE</span>
                    <Link href="/how-it-works">How it works ↗</Link>
                  </span>
                </div>
                {children}
              </div>
            </div>
          </div>
        </PlanProvider>
      </body>
    </html>
  );
}
