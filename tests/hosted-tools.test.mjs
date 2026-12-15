import { expect, test } from "bun:test";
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
    const block = page.split("      " + name + ": {")[1].split("        fields:")[0];
    expect(block).toContain("event: '" + event + "', price: '" + usd.toFixed(3) + "'");
    if (process.env.APIFY_PRICES_LIVE === "1") {
      const response = await fetch("https://api.apify.com/v2/acts/m1vj~" + name + "-mcp", {
        signal: AbortSignal.timeout(8000),
      });
      expect(response.ok).toBe(true);
      const actor = (await response.json()).data;
      expect(actor.isPublic).toBe(true);
      const active = actor.pricingInfos.filter(p => Date.parse(p.startedAt) <= Date.now()
        && (!p.endedAt || Date.parse(p.endedAt) > Date.now())).at(-1);
      expect(active.pricingPerEvent.actorChargeEvents[event].eventPriceUsd).toBe(usd);
    }
  }, 10000);
}
