const CLIENT_INFO = { name: "veriweb-workbench", title: "VeriWeb deterministic workbench", version: "1.0.0" };
const REQUESTED_PROTOCOL = "2025-06-18";
const HEADER_FROM_PROTOCOL = "2025-06-18";
const ALLOWED_HEADERS = new Set(["content-type", "accept", "mcp-protocol-version", "mcp-session-id"]);
const MAX_RESPONSE_BYTES = 512 * 1024;

export class McpError extends Error {
  constructor(code, message, detail = {}) {
    super(message);
    this.name = "McpError";
    this.code = code;
    this.detail = detail;
  }
}

function parseBody(text, expectId) {
  const trimmed = text.trim();
  if (trimmed.startsWith("{")) return JSON.parse(trimmed);
  for (const line of trimmed.split("\n")) {
    if (!line.startsWith("data:")) continue;
    let message;
    try {
      message = JSON.parse(line.slice(5).trim());
    } catch {
      continue;
    }
    if (("result" in message || "error" in message) && message.id === expectId) return message;
  }
  throw new McpError("bad_response", "The server's reply was not a JSON-RPC response.");
}

export class McpBridge {
  constructor({ url, fetchImpl, onWire, timeoutMs = 20_000 } = {}) {
    const parsed = new URL(url);
    const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(parsed.hostname);
    if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && loopback)) {
      throw new McpError("insecure_endpoint", "An MCP endpoint must use https, except on a loopback host.");
    }
    if (parsed.username || parsed.password || parsed.search) {
      throw new McpError("unsafe_endpoint", "An MCP endpoint URL may not carry credentials or a query string.");
    }
    this.url = parsed.href;
    this.origin = parsed.origin;
    this.fetchImpl = fetchImpl || null;
    this.onWire = onWire || null;
    this.timeoutMs = timeoutMs;
    this.rpcId = 0;
    this.session = null;
    this._initPromise = null;
  }

  reset() {
    this.session = null;
    this._initPromise = null;
  }

  headers() {
    const headers = { "Content-Type": "application/json", Accept: "application/json, text/event-stream" };
    if (this.session?.protocolVersion >= HEADER_FROM_PROTOCOL) headers["MCP-Protocol-Version"] = this.session.protocolVersion;
    if (this.session?.sessionId) headers["Mcp-Session-Id"] = this.session.sessionId;
    for (const name of Object.keys(headers)) {
      if (!ALLOWED_HEADERS.has(name.toLowerCase())) throw new McpError("header_blocked", `Header ${name} is not allowed on MCP requests.`);
    }
    return headers;
  }

  #assertCurrent(session) {
    if (this.session !== session) throw new McpError("session_reset", "The MCP session was reset during the request.");
  }

  async send(method, params, { notification = false, session = this.session } = {}) {
    this.#assertCurrent(session);
    const body = { jsonrpc: "2.0", method, params: params ?? {} };
    if (!notification) body.id = ++this.rpcId;
    const headers = this.headers();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    const wire = { direction: "request", method, id: body.id ?? null, url: this.url, headers: Object.keys(headers), body };
    this.onWire?.(wire);
    let response;
    let text;
    try {
      response = await (this.fetchImpl || globalThis.fetch)(this.url, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        signal: controller.signal,
        credentials: "omit",
        referrerPolicy: "no-referrer",
        redirect: "error",
      });
      text = notification ? "" : await response.text();
    } catch (error) {
      const timedOut = controller.signal.aborted;
      this.onWire?.({ direction: "error", method, id: body.id ?? null, message: timedOut ? "timed out" : "network error" });
      throw new McpError(
        timedOut ? "timeout" : "unreachable",
        timedOut ? `No answer from ${this.origin} within ${this.timeoutMs / 1000} s.` : `Could not reach ${this.origin}. It may be offline, or it may not allow this page's origin.`,
        { cause: String(error?.message || error) },
      );
    } finally {
      clearTimeout(timer);
    }
    this.#assertCurrent(session);
    const sessionId = response.headers?.get?.("Mcp-Session-Id");
    if (sessionId && session) session.sessionId = sessionId;
    if (notification) {
      this.onWire?.({ direction: "response", method, id: null, status: response.status, body: null });
      if (!response.ok) throw new McpError("http_error", `${this.origin} answered HTTP ${response.status}.`, { status: response.status });
      return null;
    }
    if (text.length > MAX_RESPONSE_BYTES) throw new McpError("too_large", "The server's reply is larger than this page accepts.");
    if (response.status === 402) {
      let payment = null;
      try {
        payment = JSON.parse(text);
      } catch {
        payment = null;
      }
      this.onWire?.({ direction: "response", method, id: body.id, status: 402, body: payment });
      throw new McpError("payment_required", payment?.error || "This check is a paid one on the hosted endpoint.", { payment });
    }
    if (!response.ok) {
      this.onWire?.({ direction: "response", method, id: body.id, status: response.status, body: text.slice(0, 300) });
      throw new McpError("http_error", `${this.origin} answered HTTP ${response.status}.`, { status: response.status });
    }
    let message;
    try {
      message = parseBody(text, body.id);
    } catch (error) {
      if (error instanceof McpError) throw error;
      throw new McpError("bad_response", "The server's reply was not valid JSON.");
    }
    this.onWire?.({ direction: "response", method, id: body.id, status: response.status, body: message });
    if (message.jsonrpc !== "2.0" || message.id !== body.id) throw new McpError("bad_response", "The server answered a different request.");
    if (message.error) throw new McpError("rpc_error", message.error.message || "The server reported an error.", { rpcCode: message.error.code });
    return message.result;
  }

  initialize() {
    return this._initPromise ??= this.#startSession();
  }

  async #startSession() {
    const session = { protocolVersion: "", sessionId: "", serverInfo: null };
    this.session = session;
    try {
      const result = await this.send("initialize", { protocolVersion: REQUESTED_PROTOCOL, capabilities: {}, clientInfo: CLIENT_INFO });
      if (typeof result?.protocolVersion !== "string" || !result.capabilities?.tools) {
        throw new McpError("bad_response", "The server did not offer MCP tools.");
      }
      session.protocolVersion = result.protocolVersion;
      session.serverInfo = result.serverInfo || null;
      await this.send("notifications/initialized", {}, { notification: true, session });
      return session;
    } catch (error) {
      if (this.session === session) this.reset();
      throw error;
    }
  }

  async listTools() {
    const session = await this.initialize();
    const result = await this.send("tools/list", {}, { session });
    if (!Array.isArray(result?.tools)) throw new McpError("bad_response", "The server returned no tool list.");
    return result.tools;
  }

  async callTool(name, args) {
    const session = await this.initialize();
    const result = await this.send("tools/call", { name, arguments: args ?? {} }, { session });
    const text = (result?.content || []).filter((part) => part?.type === "text").map((part) => part.text).join("\n");
    if (result?.isError) {
      let detail = null;
      try {
        detail = JSON.parse(text);
      } catch {
        detail = null;
      }
      throw new McpError("tool_refused", detail?.message || text || "The tool refused this input.", { toolCode: detail?.error || "" });
    }
    return { text, structuredContent: result?.structuredContent ?? null };
  }
}
