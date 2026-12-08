import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { EXAMPLES } from "../site/js/capabilities.js";
import { Engine } from "../site/runtime/engine.js";
import { FakeWeb, pickTool, readFixture, ROUTER, TEST_KEY } from "./helpers/harness.mjs";
import { MockMcp } from "./helpers/mock_mcp.mjs";

// The published network reaches ProofGate through site actions. This file proves the other
// path the spec allows, an MCP descriptor in the network data, with the unchanged reference
// runtime as the MCP client and a real HTTP server on a loopback port.
const BASE = "https://fixture.test";
const DRAFT = EXAMPLES["claims-draft"].arguments;
const mock = new MockMcp().listen();
afterAll(() => mock.stop());

let restore = () => {};
afterEach(() => {
  restore();
  mock.requests.length = 0;
});

function setup({ consent = "allow", allowed = [mock.origin] } = {}) {
  const web = new FakeWeb();
  web.passthrough.push(mock.origin);
  web.json(`${BASE}/agent-manifest.json`, {
    networks: [{ name: "mcp_fixture", front_man: "checker", hocon: "./mcp_fixture.network.json" }],
    llm_router: { base_url: ROUTER, byok_router: ROUTER, mock: false },
    allowed_peers: allowed,
    peer_policy: { mode: "closed" },
  });
  web.json(`${BASE}/mcp_fixture.network.json`, {
    metadata: { description: "One agent with one MCP descriptor." },
    llm_config: { model_name: "test/model" },
    max_steps: 4,
    tools: [{
      name: "checker",
      function: { description: "Checks quotes.", parameters: { type: "object", properties: { request: { type: "string" } }, required: ["request"] } },
      instructions: "Check the quotes with the tool.",
      tools: [{ url: mock.url, tools: ["verify_claim_grounding"] }],
    }],
  });
  web.json(`${BASE}/links.json`, { version: 1, networks: {} });
  web.router([pickTool(/verify_claim_grounding/, DRAFT), { text: "One quote is not in the source." }]);
  restore = web.install();
  const engine = new Engine({ originUrl: BASE, byokKey: TEST_KEY, routerOverride: ROUTER });
  const asked = [];
  engine.onConsent = async (info) => {
    asked.push(info);
    return consent;
  };
  return { web, engine, asked };
}

describe("an MCP descriptor run by the reference runtime", () => {
  test("initialize, tools/list and tools/call reach the server, and the receipt reaches the agent", async () => {
    const { web, engine, asked } = setup();
    const result = await engine.runTurn("Check these quotes.");
    expect(result.text).toBe("One quote is not in the source.");
    expect(mock.methods.filter((method) => !method.startsWith("notifications/"))).toEqual(["initialize", "tools/list", "tools/call"]);
    expect(mock.requests.at(-1).params).toEqual({ name: "verify_claim_grounding", arguments: DRAFT });
    const receipt = (await readFixture("claims-draft")).receipt;
    expect(web.modelCalls[1].messages.at(-1).content).toContain(receipt.receipt_sha256);
    expect(asked.map((info) => [info.kind, info.phase])).toEqual([["mcp", "discover"], ["mcp", "call"]]);
  });

  test("the MCP server never receives the visitor's key", async () => {
    const { engine } = setup();
    await engine.runTurn("Check these quotes.");
    expect(mock.requests.length).toBeGreaterThan(0);
    for (const request of mock.requests) {
      expect(request.headers.authorization).toBeUndefined();
      expect(JSON.stringify(request.headers)).not.toContain(TEST_KEY);
      expect(request.raw).not.toContain(TEST_KEY);
    }
  });

  test("the reference runtime always sends MCP-Protocol-Version, so the server's CORS policy must allow it", async () => {
    const { engine } = setup();
    await engine.runTurn("Check these quotes.");
    for (const request of mock.requests) expect(request.headers["mcp-protocol-version"]).toBe("2025-06-18");
  });

  test("when the visitor declines, the MCP server is not contacted at all", async () => {
    const { engine, asked } = setup({ consent: "decline" });
    await engine.runTurn("Check these quotes.").catch(() => null);
    expect(asked.length).toBeGreaterThan(0);
    expect(mock.requests).toHaveLength(0);
  });

  test("an MCP server the manifest does not allow is not contacted at all", async () => {
    const { engine } = setup({ allowed: [] });
    await engine.runTurn("Check these quotes.").catch(() => null);
    expect(mock.requests).toHaveLength(0);
  });
});
