// Self-check for the Substack feed fetcher's SSRF guard. Run: npm run check:substack
// No network: DNS and fetch are faked.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { mock, test } from "node:test";

registerHooks({
  resolve(spec, ctx, next) {
    try {
      return next(spec, ctx);
    } catch (err) {
      if (spec.startsWith(".")) return next(`${spec}.ts`, ctx);
      throw err;
    }
  },
});

// Fake DNS: *.internal names resolve to private addresses, everything else to a public one.
const DNS = {
  "evil.example": [{ address: "127.0.0.1", family: 4 }],
  "metadata.example": [{ address: "169.254.169.254", family: 4 }],
  "mixed.example": [{ address: "93.184.216.34", family: 4 }, { address: "10.0.0.5", family: 4 }],
  "v6.example": [{ address: "::ffff:192.168.1.1", family: 6 }],
};
mock.module("node:dns/promises", {
  namedExports: { lookup: async (host) => DNS[host] ?? [{ address: "93.184.216.34", family: 4 }] },
});

let fetched = [];
let routes = {};
globalThis.fetch = async (url, init) => {
  const href = String(url);
  fetched.push(href);
  assert.equal(init.redirect, "manual", "redirects must never be followed automatically");
  const r = routes[href];
  if (!r) return new Response("not found", { status: 404 });
  return r.redirect ? new Response(null, { status: 302, headers: { location: r.redirect } }) : new Response(r.body, { status: 200 });
};
const reset = (r) => ((routes = r), (fetched = []));
console.error = () => {}; // fetchFeed logs refusals; the assertions check them

const { fetchFeed, isPrivateAddress } = await import("../lib/substack.ts");

test("private and special addresses are refused", () => {
  for (const ip of ["127.0.0.1", "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.0.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "224.0.0.1", "::1", "::", "fd00::1", "fe80::1", "::ffff:10.0.0.1", "not-an-ip"])
    assert.equal(isPrivateAddress(ip), true, ip);
  for (const ip of ["93.184.216.34", "8.8.8.8", "172.32.0.1", "100.128.0.1", "2606:4700::1111"]) assert.equal(isPrivateAddress(ip), false, ip);
});

test("a public newsletter feed is fetched", async () => {
  reset({ "https://good.example/feed": { body: "<rss>ok</rss>" } });
  assert.equal(await fetchFeed("good.example"), "<rss>ok</rss>");
});

test("a redirect to another public host is followed", async () => {
  reset({ "https://apex.example/feed": { redirect: "https://www.apex.example/feed" }, "https://www.apex.example/feed": { body: "<rss>www</rss>" } });
  assert.equal(await fetchFeed("apex.example"), "<rss>www</rss>");
});

for (const [name, host] of [["a host resolving to loopback", "evil.example"], ["a host resolving to cloud metadata", "metadata.example"], ["a host with one private address among public ones", "mixed.example"], ["an IPv4-mapped IPv6 private address", "v6.example"]]) {
  test(`refused before any request: ${name}`, async () => {
    reset({});
    assert.equal(await fetchFeed(host), null);
    assert.deepEqual(fetched, []);
  });
}

test("a redirect to plain http is upgraded to https, never fetched over http", async () => {
  reset({ "https://up.example/feed": { redirect: "http://www.up.example/feed" }, "https://www.up.example/feed": { body: "<rss>up</rss>" } });
  assert.equal(await fetchFeed("up.example"), "<rss>up</rss>");
  assert.ok(fetched.every((u) => u.startsWith("https://")));
});

test("an http redirect to a private host is still refused", async () => {
  reset({ "https://up2.example/feed": { redirect: "http://evil.example/feed" } });
  assert.equal(await fetchFeed("up2.example"), null);
  assert.deepEqual(fetched, ["https://up2.example/feed"]);
});

for (const [name, target] of [["to a private host", "https://evil.example/feed"], ["to http on a non-default port", "http://good2.example:8080/feed"],["to a raw IP", "https://169.254.169.254/latest/meta-data"], ["to a non-default port", "https://good3.example:8443/feed"], ["with credentials", "https://user:pw@good4.example/feed"]]) {
  test(`a redirect ${name} is refused`, async () => {
    reset({ "https://hop.example/feed": { redirect: target } });
    assert.equal(await fetchFeed(`hop.example`), null);
    assert.deepEqual(fetched, ["https://hop.example/feed"], "the redirect target must not be requested");
    delete routes["https://hop.example/feed"];
  });
}

test("redirect loops stop after 3 hops", async () => {
  reset({ "https://loop.example/feed": { redirect: "https://loop.example/feed" } });
  assert.equal(await fetchFeed("loop.example"), null);
  assert.equal(fetched.length, 4);
});
