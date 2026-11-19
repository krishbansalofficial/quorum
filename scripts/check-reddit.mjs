// Self-check for the Reddit feed parser. Run: node scripts/check-reddit.mjs
// Node strips the TypeScript types itself (Node 22.18+), and lib/reddit.ts has only type imports.
import assert from "node:assert/strict";
import { parseFeed, parseListing, retryAfterMs, searchTerms } from "../lib/reddit.ts";

assert.equal(searchTerms("Will the U.S. invade Iran before 2027?"), "invade iran");
assert.equal(searchTerms("Will the Fed cut rates in December?"), "fed cut rates");
assert.equal(retryAfterMs("2"), 2000);
assert.equal(retryAfterMs("0"), 0);
assert.equal(retryAfterMs("not-a-delay"), null);

const feed = `<feed><entry>
  <author><name>/u/steppe_strategist</name></author>
  <content type="html">&lt;!-- SC_OFF --&gt;&lt;div class="md"&gt;&lt;p&gt;Talks stalled &amp;amp; nothing changed.&lt;/p&gt;&lt;/div&gt; submitted by /u/steppe_strategist [link]</content>
  <published>${new Date(Date.now() - 3 * 3.6e6).toISOString()}</published>
  <title>Ceasefire &amp;quot;imminent&amp;quot; again?</title>
</entry><entry>
  <author><name>/u/link_poster</name></author>
  <content type="html">submitted by /u/link_poster [link]</content>
  <published>2026-01-01T00:00:00Z</published>
  <title>Just a link</title>
</entry></feed>`;

const [a, b] = parseFeed(feed, "reddit:r/geopolitics", "pm-1");
assert.equal(a.author, "u/steppe_strategist");
assert.equal(a.text, 'Ceasefire "imminent" again? — Talks stalled & nothing changed.');
assert.equal(a.ago, "3h");
assert.equal(a.stance, "neutral");
assert.deepEqual(a.marketIds, ["pm-1"]);
assert.equal(b.text, "Just a link"); // a link post has no body, so only the title is kept

const listing = JSON.stringify({ data: { children: [
  { data: { title: "Fed cut odds", selftext: "CPI  came in\n soft.", author: "rate_watcher", created_utc: Date.now() / 1000 - 5 * 3600 } },
  { data: { title: "Link only", selftext: "", author: "linker", created_utc: 0 } },
] } });
const [c, d] = parseListing(listing, "reddit:r/Economics", "pm-2");
assert.equal(c.author, "u/rate_watcher");
assert.equal(c.text, "Fed cut odds — CPI came in soft.");
assert.equal(c.ago, "5h");
assert.equal(c.stance, "neutral");
assert.equal(d.text, "Link only");
assert.equal(d.ago, "recently");
assert.deepEqual(parseListing("{}", "x", "y"), []);

console.log("reddit parser: all checks passed");
