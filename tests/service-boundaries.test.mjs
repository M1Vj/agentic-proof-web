import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PROOFGATE, PLANNED } from "../site/js/capabilities.js";
import { AgentNetwork } from "../site/runtime/kernel.js";
import { NETWORK_NAME, ROOT, readSite, readSiteJson } from "./helpers/harness.mjs";

const { test } = await import(typeof Bun === "undefined" ? "node:test" : "bun:test");
const network = new AgentNetwork(await readSiteJson(NETWORK_NAME + ".network.json"), NETWORK_NAME);

test("the guide distinguishes the outbound page service, inbound facade and loopback fixture", async () => {
  const guide = (await readFile(new URL("README.md", ROOT), "utf8")).replace(/\s+/g, " ");
  const manifest = await readSiteJson("agent-manifest.json");
  assert.deepEqual(manifest.site_services.map(service => service.url), [PROOFGATE.url]);
  assert.equal(manifest.agent_mcp.available, false);
  for (const agent of network.config.tools) {
    for (const ref of agent.tools) assert.notEqual(network.classifyTool(ref).kind, "mcp");
  }
  const builder = await readSite("tools/index.html");
  for (const companion of PLANNED) {
    const name = companion.name.split(" ")[0];
    assert.ok(builder.includes('id="store-' + name.toLowerCase() + '"'));
    assert.ok(guide.includes(name));
  }
  assert.match(guide, /outbound .*ProofGate/);
  assert.match(guide, /inbound .*MCP facade .*unavailable/);
  assert.match(guide, /native-mcp\.test\.mjs.{0,120}loopback/);
  assert.doesNotMatch(guide, /are (?:not|not yet) deployed/);
});

test("the router and both receipt specialists condition page retrieval on available actions", () => {
  for (const name of [network.findFrontMan(), "claim_and_citation_auditor", "web_and_email_release_auditor"]) {
    const { instructions } = network.getAgentSpec(name);
    assert.match(instructions, /website_get_receipt exists.*page state lists it/i, name);
    assert.match(instructions, /pasted or remote ID.*provenance/i, name);
    assert.match(instructions, /every not-tested item/i, name);
  }
});

test("the router and web specialist redirect sample requests when the action is absent", () => {
  for (const name of [network.findFrontMan(), "web_and_email_release_auditor"]) {
    const { instructions } = network.getAgentSpec(name);
    assert.match(instructions, /only if website_show_sample_receipt is available/i, name);
    assert.match(instructions, /otherwise.*VeriWeb page/i, name);
  }
});


test("identical receipt IDs in separate ledgers do not establish provenance", async () => {
  const { Workbench } = await import("../site/js/workbench.js");
  const page = new Workbench({ bridge: {}, consent: {} });
  const bridge = new Workbench({ bridge: {}, consent: {} });
  page.loadSample = id => readSiteJson("fixtures/" + id + ".json");
  bridge.loadSample = page.loadSample;
  const local = await page.showSample("claims-draft");
  const remote = await bridge.showSample("claims-fixed");
  assert.equal(local.receipt_id, "r1");
  assert.equal(remote.receipt_id, "r1");
  assert.equal(page.getReceipt("r1").ok, false);
  const localRef = page.getState().receipts_on_page[0].selection_ref;
  const remoteRef = bridge.getState().receipts_on_page[0].selection_ref;
  assert.equal(page.getReceipt(localRef).status, "fail");
  assert.equal(bridge.getReceipt(remoteRef).status, "pass");
  assert.equal(page.getReceipt(remoteRef).ok, false);
  assert.notEqual(page.getReceipt(localRef).hash_verified, undefined);
  assert.ok(Array.isArray(local.not_tested) && local.not_tested.length > 0);
  assert.ok(local.not_tested.every((item) => typeof item.item === "string" && typeof item.reason === "string"));
});
