import { expect, test } from "bun:test";
import { runInNewContext } from "node:vm";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

const page = readFileSync(new URL("../site/tools/index.html", import.meta.url), "utf8");
// Public Apify GET /v2/acts/m1vj~{name}-mcp, pricingInfos[].pricingPerEvent
// actorChargeEvents, checked on 2026-12-15. Use APIFY_PRICES_LIVE=1 to refresh verification.
const prices = {
  citepulse: ["citation-verify", 0.01],
  proofgate: ["grounding-check", 0.005],
  edgarpulse: ["sec-filings-lookup", 0.01],
  pkgguard: ["package-audit", 0.005],
  stacklens: ["ai-readiness-check", 0.005],
};

const events = {
  citepulse: ["citation-verify", "paper-search", "citation-graph", "reference-list-audit"],
  proofgate: ["grounding-check", "email-auth-check", "web-release-check", "hreflang-cluster", "merchant-feed-check"],
  edgarpulse: ["sec-filings-lookup", "sec-xbrl-financials", "sec-8k-events", "gleif-lei-verify"],
  pkgguard: ["package-audit", "sbom-audit", "osv-batch-check", "package-compare"],
  stacklens: ["tech-stack-check", "ai-readiness-check", "email-domain-check", "security-headers-check"],
};

// Exercise the same pure builders as the static page, without granting a DOM or network.
const source = page.split("const tasks = ")[1].split("const drafts =")[0];
const tasks = runInNewContext("const tasks = " + source + "\ntasks", {}, { timeout: 1000 });
function build(name, overrides) {
  const task = tasks[name];
  const values = Object.fromEntries(task.fields.map(f => [f.key, f.example]));
  return task.build({ ...values, ...overrides }, field => { throw Error(field); });
}

test("normalize real identifiers and reject malformed requests", () => {
  expect(build("edgarpulse", { company: "cik0000320193" }).ticker_or_cik).toBe("CIK0000320193");
  expect(build("citepulse", { doi: "https://doi.org/10.1038/nature14539" }).doi).toBe("10.1038/nature14539");
  for (const [name, field, value] of [
    ["edgarpulse", "company", "CIK000"], ["edgarpulse", "count", "101"],
    ["citepulse", "doi", "https://doi.org/10.1234/../foo"], ["citepulse", "doi", "wrong"],
    ["pkgguard", "version", "^1.0.0"], ["pkgguard", "pkg", "file:local"],
    ["stacklens", "html", "https://example.org"],
  ]) expect(() => build(name, { [field]: value })).toThrow(field);
  const request = build("proofgate", { source: "🌿 Open", quote: "Open" });
  expect(request.normalize_whitespace).toBe(false);
  expect(request.sources[0].text.indexOf(request.claims[0].verbatim_quote)).toBe(3);
});

test("the builder script can run under the locked content policy", () => {
  const js = page.match(/<script>([\s\S]*?)<\/script>/)[1];
  const hash = createHash("sha256").update(js).digest("base64");
  expect(page).toContain("script-src 'sha256-" + hash + "'");
  expect(page).toContain("default-src 'none'");
});

test("the quote task identifies free receipt and local paths", () => {
  expect(page).toContain('href="../#workbench"');
  expect(page).toContain("Exact matching is free here");
  expect(page).toContain("$('free-route').hidden = current !== 'proofgate'");
});

for (const [name, [event, usd]] of Object.entries(prices)) {
  test(name + " links to the intended Actor and lists its verified event price", async () => {
    const url = "https://apify.com/m1vj/" + name + "-mcp";
    expect(page).toContain('id="store-' + name + '" href="' + url + '"');
    expect(tasks[name].event).toBe(event);
    expect(tasks[name].price).toBe(usd.toFixed(3));
    expect(build(name, {})).toBeDefined();
    if (process.env.APIFY_PRICES_LIVE === "1") {
      const response = await fetch("https://api.apify.com/v2/acts/m1vj~" + name + "-mcp", {
        signal: AbortSignal.timeout(8000),
      });
      expect(response.ok).toBe(true);
      const actor = (await response.json()).data;
      expect(actor.isPublic).toBe(true);
      const active = actor.pricingInfos.filter(p => Date.parse(p.startedAt) <= Date.now()
        && (!p.endedAt || Date.parse(p.endedAt) > Date.now())).at(-1);
      const charges = active.pricingPerEvent.actorChargeEvents;
      expect(Object.keys(charges).sort()).toEqual([...events[name]].sort());
      expect(charges[event].eventPriceUsd).toBe(usd);
    }
  }, 10000);
}
