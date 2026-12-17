import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { mountEditor } from "../site/js/quote-editor.js";
import { checkVerifier, decide, evidence, ground, preflight, tamper } from "../site/js/quote-repair.js";
import { canonicalizeJson, sha256Hex, verifyReceipt } from "../site/js/receipts.js";
import { FakeWeb, readFixture, readSite } from "./helpers/harness.mjs";

const { test } = await import(typeof Bun === "undefined" ? "node:test" : "bun:test");
const fixture = await readFixture("repair-this-quote-bundle");
const draft = () => preflight(structuredClone(fixture));

test("preflight identifies the exact source interval and reconstructs a genuine failed receipt", async () => {
  const { before, source, consent, after } = await draft();
  assert.equal(consent, null);
  assert.equal(after, null);
  assert.equal(before.status, "fail");
  assert.equal((await verifyReceipt(before)).valid, true);
  assert.deepEqual(before, fixture.before);
  const [a, b] = before.metadata.claims;
  assert.equal(a.text, source.slice(a.start, a.end));
  assert.equal(source.includes(b.text), false);
  assert.equal(before.findings.length, 1);
  assert.equal(before.findings[0].remediation, source.slice(b.start, b.end));
  assert.deepEqual(before.findings[0].mismatch, { start: 100, end: 106, quote: "Average", expected: "Median" });
});

test("denial records consent without sending, mutating or approving a second decision", async () => {
  const run = await draft();
  const web = new FakeWeb();
  const restore = web.install();
  try {
    const denied = await decide(run, "denied");
    assert.equal(denied.before, run.before);
    assert.deepEqual(denied.before, fixture.before);
    assert.equal(denied.before.status, "fail");
    assert.equal(denied.after, null);
    assert.equal((await evidence(denied)).consent, "denied");
    await assert.rejects(decide(denied, "approved"));
    await assert.rejects(decide(run, "allow"));
    await assert.rejects(evidence(run));
    assert.deepEqual(web.requests, []);
  } finally {
    restore();
  }
});

test("approval yields a new digest and exports only public evidence", async () => {
  const result = await decide(await draft(), "approved");
  const { before, after } = result;
  assert.equal(after.status, "pass");
  assert.equal((await verifyReceipt(after)).valid, true);
  assert.notEqual(after.target_hash, before.target_hash);
  assert.notEqual(after.receipt_sha256, before.receipt_sha256);
  assert.deepEqual(after.diff_vs_baseline.resolved, ["QUOTE_MISMATCH:B"]);
  const output = await evidence({ ...result, key: "private", prompt: "private", trace: "private" });
  assert.deepEqual(output, fixture);
  assert.doesNotMatch(JSON.stringify(output), /private|prompt|provider/);
});

test("one word breaks grounding and restoring the source restores the original pass", async () => {
  const { source, before, after } = await decide(await draft(), "approved");
  const [a, b] = after.metadata.claims;
  const edit = { ...b, text: b.text.replace("Median", "Average") };
  const failed = await ground(source, [a, edit]);
  assert.deepEqual(failed, before);
  assert.equal((await verifyReceipt(failed)).valid, true);
  assert.deepEqual(await ground(source, [a, b], before), after);
  await assert.rejects(ground(source, []));
  await assert.rejects(ground(source, [{ ...b, end: source.length + 1 }]));
});

test("a one-byte edit fails integrity without damaging the original", async () => {
  const { after } = await decide(await draft(), "approved");
  const result = await tamper(after);
  const { receipt_sha256, ...unsigned } = after;
  const bytes = Buffer.from(canonicalizeJson(unsigned));
  const offset = bytes.indexOf("Median");
  assert(offset >= 0);
  bytes[offset] = "m".charCodeAt(0);
  assert.equal(result.computed, await sha256Hex(bytes.toString()));
  assert.notEqual(result.computed, receipt_sha256);
  assert.equal(result.valid, false);
  assert.equal((await verifyReceipt(after)).valid, true);
});

test("an unreachable, invalid or corrupted verifier result never reuses a previous pass", async () => {
  const { after } = await decide(await draft(), "approved");
  const healthy = () => checkVerifier(async () => after);
  assert.equal((await healthy()).status, "pass");
  for (const request of [
    () => { throw new Error("unreachable"); },
    async () => { throw new Error("timeout"); },
    async () => null,
    async () => ({ status: "pass" }),
    async () => ({ ...after, summary: "changed" }),
  ]) {
    assert.deepEqual(await checkVerifier(request), { status: "unknown", receipt: null });
  }
  assert.equal((await healthy()).status, "pass");
});

test("preflight rejects a substituted reference even with a valid new bundle digest", async () => {
  const { bundle_sha256, ...changed } = structuredClone(fixture);
  changed.agents.reverse();
  const digest = await sha256Hex(canonicalizeJson(changed));
  assert.notEqual(digest, bundle_sha256);
  await assert.rejects(preflight({ ...changed, bundle_sha256: digest }), /reference bundle changed/);
});

test("changing the draft before load or after review prevents approval", async () => {
  const changed = structuredClone(fixture);
  changed.source += " ";
  await assert.rejects(preflight(changed));
  const run = await draft();
  run.before.metadata.claims[1].text = "Changed.";
  await assert.rejects(decide(run, "approved"));
});

test("the published controls drive denial, approval, all probes and reset without a network", async () => {
  const html = await readSite("index.html");
  const nodes = new Map();
  for (const [, id] of html.matchAll(/id="(editor-[\w-]+)"/g)) {
    assert(!nodes.has(id), id);
    nodes.set(id, { dataset: {}, focus() {}, addEventListener(event, fn) { this[event] = fn; } });
  }
  const get = id => nodes.get("editor-" + id);
  const web = new FakeWeb();
  const restore = web.install();
  try {
    await mountEditor({ getElementById: id => nodes.get(id) }, fixture);
    assert.equal(get("before-status").textContent, "fail");
    assert.equal(get("after-details").hidden, true);
    await get("deny").click();
    assert.match(get("decision").textContent, /Denied/);
    assert.equal(get("before-hash").textContent, fixture.before.receipt_sha256);
    assert.equal(get("tests").hidden, true);
    await get("restart").click();
    await get("approve").click();
    assert.equal(get("after-status").textContent, "pass");
    assert.equal(get("tests").hidden, false);
    for (const [id, expected] of [["tamper", /Integrity FAIL/], ["edit", /Grounding FAIL/],
      ["edit", /Grounding PASS/], ["outage", /unknown/]]) {
      await get(id).click();
      assert.match(get("probe").textContent, expected);
      assert.equal(get("after-hash").textContent, fixture.after.receipt_sha256);
    }
    await get("restart").click();
    assert.equal(get("after-details").hidden, true);
    assert.equal(get("probe").textContent, "");
    assert.equal(get("choice").hidden, false);
    assert.deepEqual(web.requests, []);
  } finally {
    restore();
  }
});

test("standalone Node verifier accepts both decisions and rejects tampered or rehashed evidence", async () => {
  const script = fileURLToPath(new URL("../scripts/verify-fixture.mjs", import.meta.url));
  const input = new URL("../fixtures/repair-this-quote-bundle.json", import.meta.url);
  assert.deepEqual(JSON.parse(readFileSync(input, "utf8")), fixture);
  const verify = data => spawnSync("node", [script, "-"], { input: JSON.stringify(data), encoding: "utf8" });
  const ok = verify(fixture);
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /Before=fail Denied=unchanged After=pass Tamper=integrity_fail Outage=unknown/);
  const denied = verify(await evidence(await decide(await draft(), "denied")));
  assert.equal(denied.status, 0, denied.stderr);
  assert.match(denied.stdout, /After=absent/);
  const { bundle_sha256, ...changed } = structuredClone(fixture);
  changed.after.summary += "!";
  assert.equal(verify({ ...changed, bundle_sha256 }).status, 1);
  assert.equal(verify({ ...changed, bundle_sha256: await sha256Hex(canonicalizeJson(changed)) }).status, 1);
});
