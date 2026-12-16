// Download this file and the JSON together. No checkout, packages or network needed.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

// Independent of the browser's serializer and WebCrypto. Object keys here are non-numeric.
function hash(value) {
  const json = JSON.stringify(value, (_, item) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return item;
    return Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]]));
  });
  return createHash("sha256").update(json).digest("hex");
}

function intact({ receipt_sha256, ...payload }) {
  return receipt_sha256 === hash(payload);
}

function checkReceipt(receipt, source) {
  assert(intact(receipt), "Receipt digest mismatch");
  assert.equal(receipt.schema_version, "proofgate_receipt_v1");
  const { claims } = receipt.metadata;
  assert.equal(receipt.target_hash, hash({ source, claims }), "Input digest mismatch");
  const misses = claims.filter(c => source.slice(c.start, c.end) !== c.text);
  assert.equal(receipt.status, misses.length ? "fail" : "pass", "Incorrect grounding status");
  assert.deepEqual(receipt.findings.map(f => f.locator), misses.map(c => "claim:" + c.id));
  return receipt.status;
}

async function replay(before, consent, verify) {
  if (consent !== "approved") return before.status;
  try {
    return await verify();
  } catch {
    return "unknown";
  }
}

async function verifyBundle({ bundle_sha256, ...bundle }) {
  const { source, consent, before, after } = bundle;
  assert.equal(hash(bundle), bundle_sha256, "Bundle digest mismatch");
  assert(["approved", "denied"].includes(consent), "Missing decision");
  assert.equal(checkReceipt(before, source), "fail");
  const [a, b] = before.metadata.claims;
  assert.equal(a.text, source.slice(a.start, a.end));
  const passage = source.slice(b.start, b.end);
  const { mismatch, remediation } = before.findings[0];
  assert.equal(remediation, passage);
  assert.equal(source.slice(mismatch.start, mismatch.end), mismatch.expected);
  assert.equal(b.text.replace(mismatch.quote, mismatch.expected), passage);
  assert(!source.includes(b.text), "Altered quote found in source");
  const denied = await replay(before, "denied", () => assert.fail("Denied run called verifier"));
  assert.equal(denied, "fail");
  assert(intact(before), "Denial changed the draft");
  const outage = await replay(before, "approved", () => { throw new Error("Unavailable"); });
  assert.equal(outage, "unknown");
  const edited = structuredClone(before);
  edited.metadata.claims[1].text = b.text.replace("Average", "average");
  assert(!intact(edited), "One-byte change went undetected");
  if (consent === "approved") {
    assert.equal(await replay(before, consent, () => checkReceipt(after, source)), "pass");
    assert.deepEqual(after.metadata.claims, [a, { ...b, text: passage }]);
    assert.notEqual(after.receipt_sha256, before.receipt_sha256);
  } else {
    assert.equal(after, null, "Denied runs cannot have an after receipt");
  }
  // Pin both public outcomes so rehashing substituted evidence cannot silently pass.
  const expected = consent === "approved"
    ? "6c7e0aed3822e12e537066aa29ab035293e25805642237f6f0d64ce498fe2024"
    : "ac9a01d803e773ceef926a65f1c14faecbe9f71123c931f61a3d3efa4470062b";
  assert.equal(bundle_sha256, expected, "Not the frozen journal example");
  console.log(`Before=${before.status} Denied=unchanged After=${after?.status ?? "absent"} Tamper=integrity_fail Outage=${outage}`);
  console.log(`Bundle SHA-256 ${bundle_sha256}`);
}

try {
  if (process.argv.length !== 3) throw new Error("Usage: node verify-fixture.mjs <bundle.json>");
  const input = process.argv[2] === "-" ? 0 : process.argv[2];
  await verifyBundle(JSON.parse(readFileSync(input, "utf8")));
} catch (error) {
  console.error("Verification failed:", error instanceof SyntaxError ? "Invalid JSON" : error.message.split("\n")[0]);
  process.exitCode = 1;
}
