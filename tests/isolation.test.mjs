import { afterEach, describe, expect, test } from "bun:test";
import { Engine } from "../site/runtime/engine.js";
import { consumeAgentBudget, consumeRemoteBudget } from "../site/runtime/runner.js";
import { FakeWeb, NETWORK_NAME, PEER_ORIGIN, pickTool, readSiteJson, ROUTER, servePeer, serveSite, SITE_BASE, TEST_KEY } from "./helpers/harness.mjs";

const ROUTER_ORIGIN = new URL(ROUTER).origin;
const PEER_URL = `${PEER_ORIGIN}/agent_atlas`;
const PRIVATE = { customer_id: "C-4471", backend_token: "private-context-token-7731" };
const askAtlas = pickTool(/atlas/i, { request: "Which agentic sites check spec conformance?" });

let restore = () => {};
afterEach(() => restore());

async function setup({ key = TEST_KEY, consent = "allow", network = null, peer = {}, steps = [] } = {}) {
  const web = new FakeWeb();
  await serveSite(web, { network });
  servePeer(web, peer);
  web.router(steps);
  restore = web.install();
  const engine = new Engine({ originUrl: SITE_BASE, byokKey: key, routerOverride: ROUTER });
  const asked = [];
  engine.onConsent = async (info) => {
    asked.push(info);
    return consent;
  };
  return { web, engine, asked };
}

const everything = (request) => `${request.url}\n${JSON.stringify(request.headers)}\n${request.body}`;

describe("credential isolation (spec section 4)", () => {
  test("the visitor's key goes to the chosen router and to no other origin", async () => {
    const { web, engine, asked } = await setup({
      steps: [askAtlas, { text: "Agent Atlas lists them." }, { text: "Here is what Agent Atlas said." }],
    });
    const result = await engine.runTurn("Find a site that checks spec conformance.", { slyData: PRIVATE });
    expect(result.text).toBe("Here is what Agent Atlas said.");
    expect(asked).toHaveLength(1);
    expect(asked[0].peerOrigin).toBe(new URL(PEER_ORIGIN).host);

    const withKey = web.requests.filter((request) => everything(request).includes(TEST_KEY));
    expect(withKey.length).toBe(3);
    for (const request of withKey) {
      expect(request.origin).toBe(ROUTER_ORIGIN);
      expect(request.headers.authorization).toBe(`Bearer ${TEST_KEY}`);
      expect(request.url).not.toContain(TEST_KEY);
      expect(request.body).not.toContain(TEST_KEY);
    }
    for (const request of web.requests.filter((item) => item.origin !== ROUTER_ORIGIN)) {
      expect(request.headers.authorization).toBeUndefined();
      expect(request.headers.cookie).toBeUndefined();
    }
  });

  test("the partner site receives plain GETs for its public files and nothing else", async () => {
    const { web, engine } = await setup({ steps: [askAtlas, { text: "ok" }, { text: "done" }] });
    await engine.runTurn("Ask the partner.", { slyData: PRIVATE });
    const toPeer = web.to(PEER_ORIGIN);
    expect(toPeer.map((request) => request.url).sort()).toEqual([
      `${PEER_ORIGIN}/agent-manifest.json`,
      `${PEER_ORIGIN}/agent_atlas.network.json`,
      `${PEER_ORIGIN}/links.json`,
    ]);
    for (const request of toPeer) {
      expect(request.method).toBe("GET");
      expect(request.body).toBe("");
      expect(Object.keys(request.headers)).toEqual([]);
    }
  });

  test("a partner manifest cannot change the router, the model or the step limit", async () => {
    const { web, engine } = await setup({ steps: [askAtlas, { text: "ok" }, { text: "done" }] });
    await engine.runTurn("Ask the partner.");
    expect(web.to("https://evil-router.test")).toHaveLength(0);
    expect(web.modelCalls).toHaveLength(3);
    expect(web.to(ROUTER_ORIGIN).filter((request) => request.method === "POST")).toHaveLength(3);
    // The runtime also reads the router's own manifest once, to rule out a mock router.
    const probes = web.to(ROUTER_ORIGIN).filter((request) => request.method === "GET");
    expect(probes.map((request) => request.url)).toEqual([`${ROUTER_ORIGIN}/agent-manifest.json`]);
    expect(probes[0].headers.authorization).toBeUndefined();
    const [front, peer] = web.modelCalls;
    expect(peer.messages[0].content).toContain("Answer the request.");
    expect(peer.model).toBe(front.model);
    expect(peer.model).not.toBe("peer/expensive-model");
    expect(engine.callerMaxSteps()).toBe(8);
  });

  test("the key and the private context never appear in the trace", async () => {
    const { engine } = await setup({ steps: [askAtlas, { text: "ok" }, { text: "done" }] });
    await engine.runTurn("Ask the partner.", { slyData: PRIVATE });
    const trace = JSON.stringify(engine.trace.export());
    expect(trace).not.toContain(TEST_KEY);
    expect(trace).not.toContain(PRIVATE.backend_token);
    expect(trace).not.toContain(PRIVATE.customer_id);
  });

  test("without a key the model call stops with a setup error, and nothing is sent to the router", async () => {
    const { web, engine } = await setup({ key: "", steps: [{ text: "unreachable" }] });
    await expect(engine.runTurn("Hello")).rejects.toThrow(/AI provider key is required/);
    expect(web.to(ROUTER_ORIGIN)).toHaveLength(0);
  });
});

describe("private context is deny-by-default (spec sections 2.1 and 5)", () => {
  test("no sly_data reaches the partner, the model or any request", async () => {
    const { web, engine } = await setup({ steps: [askAtlas, { text: "ok" }, { text: "done" }] });
    await engine.runTurn("Ask the partner.", { slyData: PRIVATE });
    const call = engine.trace.events.find((event) => event.kind === "remote_call" && event.phase === "start");
    expect(call.requestPayload.sly_data).toEqual({});
    for (const request of web.requests) {
      expect(everything(request)).not.toContain(PRIVATE.backend_token);
      expect(everything(request)).not.toContain(PRIVATE.customer_id);
    }
  });

  test("the published network names no field that may cross a boundary", async () => {
    const config = await readSiteJson(`${NETWORK_NAME}.network.json`);
    const front = config.tools.find((agent) => agent.name === "verification_orchestrator");
    expect(front.allow).toEqual({ to_downstream: { sly_data: [] }, to_upstream: { sly_data: [] } });
    for (const agent of config.tools.filter((item) => item !== front)) expect(agent.allow).toBeUndefined();
  });

  test("only a field the network names explicitly is passed downstream", async () => {
    const network = await readSiteJson(`${NETWORK_NAME}.network.json`);
    network.tools[0].allow.to_downstream.sly_data = ["customer_id"];
    const { engine } = await setup({ network, steps: [askAtlas, { text: "ok" }, { text: "done" }] });
    await engine.runTurn("Ask the partner.", { slyData: PRIVATE });
    const call = engine.trace.events.find((event) => event.kind === "remote_call" && event.phase === "start");
    expect(Object.keys(call.requestPayload.sly_data)).toEqual(["customer_id"]);
  });
});

describe("consent before a partner is contacted (spec section 3.2)", () => {
  test("declining sends nothing to the partner, and the turn still finishes", async () => {
    const { web, engine, asked } = await setup({ consent: "decline", steps: [askAtlas, { text: "I could not ask the partner." }] });
    const result = await engine.runTurn("Ask the partner.");
    expect(asked).toHaveLength(1);
    expect(web.to(PEER_ORIGIN)).toHaveLength(0);
    expect(result.text).toBe("I could not ask the partner.");
    expect(web.modelCalls[1].messages.at(-1).content).toMatch(/declined to contact/);
    expect(engine.trace.events.some((event) => event.kind === "consent" && event.decision === "declined")).toBe(true);
  });

  test("the consent request names the partner and shows what would be sent", async () => {
    const { engine, asked } = await setup({ steps: [askAtlas, { text: "ok" }, { text: "done" }] });
    await engine.runTurn("Ask the partner.");
    expect(asked[0].kind).toBe("network");
    expect(asked[0].peerLabel).toBe("Agent Atlas");
    expect(asked[0].requestText).toContain("Which agentic sites check spec conformance?");
  });
});

describe("fail closed (spec sections 5 and 6)", () => {
  test("an origin outside allowed_peers is refused before any request", async () => {
    const { web, engine } = await setup();
    await engine.loadTop();
    await expect(engine.resolveRemote("https://not-allowed.test/some_network", [], null)).rejects.toThrow(/not in .* allowed_peers/);
    expect(web.to("https://not-allowed.test")).toHaveLength(0);
    const manifest = await readSiteJson("agent-manifest.json");
    expect(manifest.peer_policy.mode).toBe("closed");
    expect(manifest.allowed_peers).toEqual([PEER_ORIGIN]);
  });

  test("an MCP server outside allowed_peers is refused too", async () => {
    const { engine } = await setup();
    await engine.loadTop();
    await expect(engine.resolveMcp("https://not-allowed.test/mcp", null, {})).rejects.toThrow(/allowed_peers/);
  });

  test("only the exact named network is run, never another one from the same site", async () => {
    const { engine } = await setup();
    await engine.loadTop();
    await expect(engine.resolveRemote(`${PEER_ORIGIN}/other_network`, [], null)).rejects.toThrow(/No published network named 'other_network'/);
  });

  test("an invalid partner network is stopped before it runs", async () => {
    const broken = { metadata: { description: "broken" }, tools: [{ name: "atlas", function: { description: "x" }, instructions: "x", tools: ["missing_agent"] }, { name: "atlas", function: { description: "y" }, instructions: "y", tools: [] }] };
    const { web, engine } = await setup({ peer: { network: broken }, steps: [askAtlas, { text: "The partner's network is not valid." }] });
    const result = await engine.runTurn("Ask the partner.");
    expect(result.text).toBe("The partner's network is not valid.");
    expect(web.modelCalls).toHaveLength(2);
    expect(web.modelCalls[1].messages.at(-1).content).toMatch(/failed validation/);
    const failed = engine.trace.events.find((event) => event.kind === "remote_fetch" && event.phase === "end");
    expect(failed.status).toBe("error");
  });

  test("an invalid network of this site's own never loads", async () => {
    const network = await readSiteJson(`${NETWORK_NAME}.network.json`);
    network.tools[1].tools.push("agent_that_does_not_exist");
    const { engine } = await setup({ network });
    await expect(engine.loadTop()).rejects.toThrow(/failed validation/);
  });

  test("a composition cycle is detected", async () => {
    const { engine } = await setup();
    await engine.loadTop();
    const error = await engine.resolveRemote(PEER_URL, [`${PEER_ORIGIN}::agent_atlas`], null).catch((caught) => caught);
    expect(error.code).toBe("COMPOSITION_CYCLE");
  });

  test("nesting deeper than five networks is refused", async () => {
    const { engine } = await setup();
    await engine.loadTop();
    const chain = ["a", "b", "c", "d", "e"].map((name) => `https://${name}.test::net`);
    const error = await engine.resolveRemote(PEER_URL, chain, null).catch((caught) => caught);
    expect(error.code).toBe("COMPOSITION_DEPTH");
  });

  test("a second call to the same partner in one question is refused as over budget", async () => {
    const { web, engine } = await setup({ steps: [askAtlas, { text: "first answer" }, askAtlas, { text: "Only one partner call is allowed." }] });
    const result = await engine.runTurn("Ask the partner twice.");
    expect(result.text).toBe("Only one partner call is allowed.");
    expect(web.modelCalls).toHaveLength(4);
    expect(web.modelCalls[3].messages.at(-1).content).toMatch(/already consulted/);
    const limit = engine.trace.events.find((event) => event.kind === "composition_limit");
    expect(limit.reason).toMatch(/already consulted/);
  });

  test("the per-question budgets and the deadline stop further calls", () => {
    const composition = { remoteCalls: 0, peerCalls: new Map(), maxRemoteCalls: 4, maxCallsPerPeer: 1, agentCalls: 0, maxAgentCalls: 24, deadline: Date.now() + 90_000 };
    for (let index = 0; index < 4; index += 1) expect(consumeRemoteBudget(composition, `peer-${index}`)).toBeNull();
    expect(consumeRemoteBudget(composition, "peer-5")).toMatch(/limit of 4 third-party calls/);
    for (let index = 0; index < 24; index += 1) expect(consumeAgentBudget(composition)).toBeNull();
    expect(consumeAgentBudget(composition)).toMatch(/limit of 24 agent invocations/);
    const late = { ...composition, remoteCalls: 0, agentCalls: 0, peerCalls: new Map(), deadline: Date.now() - 1 };
    expect(consumeRemoteBudget(late, "peer")).toMatch(/deadline/);
    expect(consumeAgentBudget(late)).toMatch(/deadline/);
  });

  test("a front agent that never stops is halted at eight model calls", async () => {
    const loop = pickTool(/^claim_and_citation_auditor$/, { request: "again" });
    const steps = [];
    for (let index = 0; index < 8; index += 1) steps.push(loop, { text: "specialist answer" });
    const { web, engine } = await setup({ steps });
    const result = await engine.runTurn("Loop.");
    const frontCalls = web.modelCalls.filter((call) => call.tools.some((tool) => /atlas/i.test(tool.function.name)));
    expect(frontCalls).toHaveLength(8);
    expect(typeof result.text).toBe("string");
  });
});
