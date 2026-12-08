import { afterAll, describe, expect, test } from "bun:test";
import { EXAMPLES, PROOFGATE } from "../site/js/capabilities.js";
import { McpBridge, McpError } from "../site/js/mcp-bridge.js";
import { verifyReceipt } from "../site/js/receipts.js";
import { readFixture } from "./helpers/harness.mjs";
import { MockMcp } from "./helpers/mock_mcp.mjs";

const ALLOWED = new Set(["content-type", "accept", "mcp-protocol-version", "mcp-session-id"]);
const server = new MockMcp().listen();
afterAll(() => server.stop());

describe("MCP bridge over HTTP", () => {
  test("initialize, tools/list and tools/call run end to end and return a verifiable receipt", async () => {
    const wire = [];
    const bridge = new McpBridge({ url: server.url, onWire: (event) => wire.push(event) });
    const tools = await bridge.listTools();
    expect(tools.map((tool) => tool.name)).toContain("verify_claim_grounding");
    const reply = await bridge.callTool("verify_claim_grounding", EXAMPLES["claims-draft"].arguments);
    expect(server.methods).toEqual(["initialize", "notifications/initialized", "tools/list", "tools/call"]);
    expect((await verifyReceipt(reply.structuredContent)).valid).toBe(true);
    expect(reply.structuredContent).toEqual((await readFixture("claims-draft")).receipt);
    expect(JSON.parse(reply.text)).toEqual(reply.structuredContent);
    expect(wire.filter((event) => event.direction === "request").map((event) => event.method)).toEqual(server.methods);
  });

  test("the session is initialized once and reused", async () => {
    const mock = new MockMcp();
    const bridge = new McpBridge({ url: "https://mcp.test/mcp", fetchImpl: mock.fetchImpl });
    await bridge.listTools();
    await bridge.callTool("verify_claim_grounding", EXAMPLES["claims-draft"].arguments);
    await bridge.callTool("verify_claim_grounding", EXAMPLES["claims-draft"].arguments);
    expect(mock.methods.filter((method) => method === "initialize")).toHaveLength(1);
  });

  test("requests carry only allow-listed headers, and never credentials", async () => {
    const seen = [];
    const mock = new MockMcp();
    const bridge = new McpBridge({
      url: "https://mcp.test/mcp",
      fetchImpl: (url, init) => {
        seen.push(init);
        return mock.fetchImpl(url, init);
      },
    });
    await bridge.callTool("verify_claim_grounding", EXAMPLES["claims-draft"].arguments);
    expect(seen.length).toBe(3);
    for (const init of seen) {
      expect(init.method).toBe("POST");
      expect(init.credentials).toBe("omit");
      expect(init.referrerPolicy).toBe("no-referrer");
      expect(init.redirect).toBe("error");
      for (const name of Object.keys(init.headers)) expect(ALLOWED.has(name.toLowerCase())).toBe(true);
      expect(Object.keys(init.headers).map((name) => name.toLowerCase())).not.toContain("authorization");
    }
  });

  test("MCP-Protocol-Version is sent only when the server negotiated 2025-06-18 or later", async () => {
    const older = new MockMcp({ protocolVersion: "2025-03-26" });
    await new McpBridge({ url: "https://mcp.test/mcp", fetchImpl: older.fetchImpl }).listTools();
    for (const request of older.requests) expect(request.headers["mcp-protocol-version"]).toBeUndefined();

    const newer = new MockMcp({ protocolVersion: "2025-06-18" });
    await new McpBridge({ url: "https://mcp.test/mcp", fetchImpl: newer.fetchImpl }).listTools();
    expect(newer.requests[0].headers["mcp-protocol-version"]).toBeUndefined();
    expect(newer.requests.at(-1).headers["mcp-protocol-version"]).toBe("2025-06-18");
  });

  test("a paid tool's HTTP 402 becomes a payment_required error", async () => {
    const bridge = new McpBridge({ url: server.url });
    const error = await bridge.callTool("verify_web_release", { url: "https://example.com" }).catch((caught) => caught);
    expect(error).toBeInstanceOf(McpError);
    expect(error.code).toBe("payment_required");
  });

  test("server errors, bad replies and timeouts fail with a named code", async () => {
    const cases = [
      [() => new Response("down", { status: 503 }), "http_error"],
      [() => new Response("<html>", { status: 200 }), "bad_response"],
      [() => Response.json({ jsonrpc: "2.0", id: 999, result: {} }), "bad_response"],
      [() => Response.json({ jsonrpc: "2.0", id: 1, error: { code: -32000, message: "boom" } }), "rpc_error"],
      [() => Response.json({ jsonrpc: "2.0", id: 1, result: { protocolVersion: "2025-03-26", capabilities: {} } }), "bad_response"],
      [() => new Response("x".repeat(600_000), { status: 200 }), "too_large"],
      [() => Promise.reject(new TypeError("fetch failed")), "unreachable"],
    ];
    for (const [fetchImpl, code] of cases) {
      const error = await new McpBridge({ url: "https://mcp.test/mcp", fetchImpl }).listTools().catch((caught) => caught);
      expect(error).toBeInstanceOf(McpError);
      expect(error.code).toBe(code);
    }
    const hung = new McpBridge({
      url: "https://mcp.test/mcp",
      timeoutMs: 20,
      fetchImpl: (_url, init) => new Promise((_resolve, reject) => init.signal.addEventListener("abort", () => reject(new Error("aborted")))),
    });
    expect((await hung.listTools().catch((caught) => caught)).code).toBe("timeout");
  });

  test("a tool that reports isError is a tool_refused error", async () => {
    const fetchImpl = async (_url, init) => {
      const body = JSON.parse(init.body);
      if (body.method === "initialize") return Response.json({ jsonrpc: "2.0", id: body.id, result: { protocolVersion: "2025-03-26", capabilities: { tools: {} } } });
      if (body.method === "notifications/initialized") return new Response(null, { status: 202 });
      return Response.json({ jsonrpc: "2.0", id: body.id, result: { isError: true, content: [{ type: "text", text: JSON.stringify({ error: "INVALID_INPUT", message: "claims is required" }) }] } });
    };
    const error = await new McpBridge({ url: "https://mcp.test/mcp", fetchImpl }).callTool("verify_claim_grounding", {}).catch((caught) => caught);
    expect(error.code).toBe("tool_refused");
    expect(error.message).toBe("claims is required");
  });

  test("an endpoint must be https, with no credentials or query string", () => {
    for (const url of ["http://mcp.test/mcp", "https://user:pass@mcp.test/mcp", "https://mcp.test/mcp?key=1", "ftp://mcp.test/mcp"]) {
      expect(() => new McpBridge({ url })).toThrow(McpError);
    }
    expect(() => new McpBridge({ url: "http://127.0.0.1:8080/mcp" })).not.toThrow();
    expect(new McpBridge({ url: PROOFGATE.url }).origin).toBe(PROOFGATE.origin);
  });
});

describe.skipIf(process.env.VERIWEB_LIVE !== "1")("live ProofGate endpoint (VERIWEB_LIVE=1)", () => {
  test("the hosted endpoint reproduces the recorded receipt byte for byte", async () => {
    const bridge = new McpBridge({ url: PROOFGATE.url });
    const tools = (await bridge.listTools()).map((tool) => tool.name);
    expect(tools).toContain("verify_claim_grounding");
    expect(tools).toContain("verify_email_auth");
    const reply = await bridge.callTool("verify_claim_grounding", EXAMPLES["claims-draft"].arguments);
    expect(reply.structuredContent).toEqual((await readFixture("claims-draft")).receipt);
    expect((await verifyReceipt(reply.structuredContent)).valid).toBe(true);
  }, 30_000);

  test("a paid check answers HTTP 402 without a key", async () => {
    const bridge = new McpBridge({ url: PROOFGATE.url });
    const error = await bridge.callTool("verify_web_release", { url: "https://example.com" }).catch((caught) => caught);
    expect(error.code).toBe("payment_required");
  }, 30_000);
});
