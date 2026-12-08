import { readFixture } from "./harness.mjs";

const FREE_TOOLS = ["verify_claim_grounding", "verify_email_auth"];
const PAID_TOOLS = ["verify_web_release", "verify_hreflang_live", "verify_merchant_feed"];

/**
 * A stand-in for the ProofGate MCP endpoint. It speaks the same JSON-RPC over HTTP,
 * answers the free checks with this site's recorded receipts and the paid ones with
 * HTTP 402, and keeps every request it saw.
 */
export class MockMcp {
  constructor({ protocolVersion = "2025-03-26", tools = [...FREE_TOOLS, ...PAID_TOOLS], tamper = false } = {}) {
    this.protocolVersion = protocolVersion;
    this.tools = tools;
    this.tamper = tamper;
    this.requests = [];
  }

  get methods() {
    return this.requests.map((request) => request.method);
  }

  async receiptFor(name, args) {
    if (name === "verify_email_auth") return (await readFixture("email-snapshot")).receipt;
    return (await readFixture(args.baseline_finding_ids ? "claims-fixed" : "claims-draft")).receipt;
  }

  async handle(request) {
    const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*" };
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
    const headers = Object.fromEntries(request.headers.entries());
    const body = JSON.parse(await request.text());
    this.requests.push({ method: body.method, params: body.params, headers, raw: JSON.stringify(body) });
    const reply = (result) => Response.json({ jsonrpc: "2.0", id: body.id, result }, { headers: cors });
    if (body.method === "initialize") {
      return reply({ protocolVersion: this.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "mock-proofgate", version: "0.0.0" } });
    }
    if (body.method === "notifications/initialized") return new Response(null, { status: 202, headers: cors });
    if (body.method === "tools/list") {
      return reply({ tools: this.tools.map((name) => ({ name, description: `Mock ${name}.`, inputSchema: { type: "object" } })) });
    }
    if (body.method === "tools/call") {
      const { name, arguments: args } = body.params;
      const paid = PAID_TOOLS.includes(name) || (name === "verify_email_auth" && !args.snapshot);
      if (paid) return Response.json({ error: "Payment required for this tool.", x402Version: 1 }, { status: 402, headers: cors });
      const receipt = await this.receiptFor(name, args);
      const sent = this.tamper ? { ...receipt, status: "pass" } : receipt;
      return reply({ content: [{ type: "text", text: JSON.stringify(sent) }], structuredContent: sent });
    }
    return Response.json({ jsonrpc: "2.0", id: body.id, error: { code: -32601, message: "Method not found" } }, { headers: cors });
  }

  // For McpBridge's fetchImpl: no socket, same wire format.
  fetchImpl = (url, init) => this.handle(new Request(url, init));

  // A real HTTP server on a loopback port, for clients that call fetch themselves.
  listen() {
    this.server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: (request) => this.handle(request) });
    this.origin = `http://127.0.0.1:${this.server.port}`;
    this.url = `${this.origin}/mcp`;
    return this;
  }

  stop() {
    this.server?.stop(true);
  }
}
