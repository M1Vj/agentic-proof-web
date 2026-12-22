// Records the sample receipts in site/fixtures/.
//   bun scripts/record-fixtures.mjs [--proofgate-repo <path to a proofgate-mcp checkout>]
// Free checks are recorded from the hosted endpoint through this site's own MCP bridge.
// Paid checks are recorded from the MIT-licensed ProofGate CLI, which runs the same engine.
import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { EXAMPLES, PROOFGATE } from "../site/js/capabilities.js";
import { McpBridge } from "../site/js/mcp-bridge.js";
import { verifyReceipt } from "../site/js/receipts.js";
import { dispatchFixtureRecording } from "./record-fixtures-dispatch.mjs";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const OUT = path.join(ROOT, "site", "fixtures");

const PAGE = (lang, alternates) => `<!doctype html><html lang="${lang}"><head><title>Northwind</title>${alternates
  .map(([code, href]) => `<link rel="alternate" hreflang="${code}" href="${href}">`)
  .join("")}</head><body><h1>Northwind</h1></body></html>`;

const CLI_INPUTS = {
  "web-release": {
    tool: "verify_web_release",
    note: "An offline copy of a launch page that still carries a noindex tag and has no canonical link.",
    arguments: {
      html: '<!doctype html><html lang="en"><head><title>Northwind API 2.4</title><meta name="robots" content="noindex, nofollow"></head><body><h1>Northwind API 2.4</h1><form id="signup" action="/signup" method="post"><input name="email"></form></body></html>',
      status_code: 200,
      headers: { "content-type": "text/html; charset=utf-8" },
      expected_canonical: "https://northwind.example/api/2-4",
      form_contract: { form_id: "signup", action: "/signup", method: "post", required_inputs: ["email", "plan"] },
      timestamp_utc: "2026-12-08T00:15:00.000Z",
    },
  },
  hreflang: {
    tool: "verify_hreflang_live",
    note: "Two offline pages. The German page does not link back to the English one.",
    arguments: {
      pages: [
        {
          url: "https://northwind.example/en/",
          html: PAGE("en", [["en", "https://northwind.example/en/"], ["de", "https://northwind.example/de/"]]),
        },
        {
          url: "https://northwind.example/de/",
          html: PAGE("de", [["de", "https://northwind.example/de/"]]),
        },
      ],
      timestamp_utc: "2026-12-08T00:20:00.000Z",
    },
  },
  "merchant-feed": {
    tool: "verify_merchant_feed",
    note: "A four-row product feed with a repeated ID, a price with no currency and an http link.",
    arguments: {
      tsv_content: [
        "id\ttitle\tdescription\tlink\timage_link\tavailability\tprice",
        "sku-1\tField notebook\tDotted, 96 pages\thttps://northwind.example/p/sku-1\thttps://northwind.example/i/sku-1.jpg\tin_stock\t12.00 USD",
        "sku-2\tDesk lamp\tWarm white LED\thttp://northwind.example/p/sku-2\thttps://northwind.example/i/sku-2.jpg\tin_stock\t39.00 USD",
        "sku-2\tDesk lamp, black\tWarm white LED\thttps://northwind.example/p/sku-2b\thttps://northwind.example/i/sku-2b.jpg\tout_of_stock\t39",
        "sku-4\tCable tray\tSteel, 60 cm\thttps://northwind.example/p/sku-4\thttps://northwind.example/i/sku-4.jpg\tsoon\t24.50 USD",
      ].join("\n"),
      timestamp_utc: "2026-12-08T00:25:00.000Z",
    },
  },
};

async function save(id, fixture) {
  const check = await verifyReceipt(fixture.receipt);
  if (!check.valid) throw new Error(`${id}: the recorded receipt does not verify: ${check.problems.join(" ")}`);
  await writeFile(path.join(OUT, `${id}.json`), `${JSON.stringify(fixture, null, 2)}\n`);
  console.log(`${id}: ${fixture.receipt.status}, ${fixture.receipt.findings.length} finding(s), sha256 ${fixture.receipt.receipt_sha256.slice(0, 12)}…`);
}

async function recordHosted() {
  const bridge = new McpBridge({ url: PROOFGATE.url });
  for (const [id, example] of Object.entries(EXAMPLES)) {
    const { structuredContent } = await bridge.callTool(example.tool, example.arguments);
    await save(id, {
      id,
      tool: example.tool,
      note: example.note,
      recorded_from: `${PROOFGATE.url} (tools/call)`,
      arguments: example.arguments,
      receipt: structuredContent,
    });
  }
}

async function recordCli(repo) {
  for (const [id, input] of Object.entries(CLI_INPUTS)) {
    let stdout;
    try {
      stdout = execFileSync("bun", ["apps/cli/src/cli.ts", "verify", input.tool, "--json", JSON.stringify(input.arguments)], { cwd: repo, encoding: "utf8" });
    } catch (error) {
      // The CLI exits 1 when a check fails, and still prints the receipt.
      if (error.status !== 1 || !error.stdout) throw error;
      stdout = error.stdout;
    }
    await save(id, {
      id,
      tool: input.tool,
      note: input.note,
      recorded_from: "proofgate-mcp CLI (local checkout), offline input",
      arguments: input.arguments,
      receipt: JSON.parse(stdout),
    });
  }
}

await dispatchFixtureRecording(process.argv.slice(2), {
  makeOutput: () => mkdir(OUT, { recursive: true }),
  recordHosted,
  recordCli,
  resolveRepo: path.resolve,
  onNoRepo: () => console.log("Skipped the CLI samples: pass --proofgate-repo <path>."),
});
