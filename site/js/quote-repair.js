import { canonicalizeJson, RECEIPT_SCHEMA, sha256Hex, verifyReceipt } from "./receipts.js";

// This example pins its inputs and clock. The public reference is never a live decision.
const DRAFT_HASH = "be35ce2322c66d6028888f1eede7662faca4c451ce3a6de62f7b4548d351a75b";
const APPROVED_BUNDLE_HASH = "6c7e0aed3822e12e537066aa29ab035293e25805642237f6f0d64ce498fe2024";
const hash = (value) => sha256Hex(canonicalizeJson(value));
const integrity = "SHA-256 proves byte integrity of recorded evidence and inputs, not independent truth of external claims.";

export async function ground(source, claims, baseline = null) {
  if (!claims.length) throw new Error("No quotes to check.");
  const findings = [];
  for (const { id, text, start, end } of claims) {
    if (!text || !Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end <= start || end > source.length) {
      throw new Error("Invalid quote or source span.");
    }
    const passage = source.slice(start, end);
    if (text === passage) continue;
    let left = 0;
    let right = 0;
    while (text[left] === passage[left]) left++;
    while (right < Math.min(text.length, passage.length) - left &&
      text.at(-1 - right) === passage.at(-1 - right)) right++;
    const quote = text.slice(left, text.length - right);
    const expected = passage.slice(left, passage.length - right);
    findings.push({
      id: `QUOTE_MISMATCH:${id}`, severity: "error", locator: `claim:${id}`,
      message: `Quote ${id} reads “${quote}”. The source reads “${expected}”.`,
      remediation: passage,
      mismatch: { start: start + left, end: end - right, quote, expected },
    });
  }
  const payload = {
    schema_version: RECEIPT_SCHEMA, tool: "local_quote_grounding",
    timestamp_utc: "2026-12-17T00:00:00.000Z",
    target_hash: await hash({ source, claims }),
    status: findings.length ? "fail" : "pass",
    summary: `${claims.length - findings.length} of ${claims.length} quotes match the cited passages.`,
    findings,
    diff_vs_baseline: baseline && !findings.length ? {
      new: [], open: [], resolved: baseline.findings.map(({ id }) => id),
    } : null,
    not_tested: [{ item: "External claims", reason: "Only the supplied excerpt was checked." }],
    metadata: { mode: "deterministic replay", integrity, claims },
  };
  const receipt = { ...payload, receipt_sha256: await hash(payload) };
  if (!(await verifyReceipt(receipt)).valid) throw new Error("Receipt integrity check failed.");
  return receipt;
}

export async function preflight(reference) {
  const { bundle_sha256, ...recorded } = reference;
  if (bundle_sha256 !== APPROVED_BUNDLE_HASH || await hash(recorded) !== APPROVED_BUNDLE_HASH) {
    throw new Error("The reference bundle changed.");
  }
  const { source } = recorded;
  const claims = recorded.before.metadata.claims;
  if (await hash({ source, claims }) !== DRAFT_HASH) throw new Error("The frozen draft changed.");
  const before = await ground(source, claims);
  if (before.status !== "fail" || before.receipt_sha256 !== recorded.before.receipt_sha256) {
    throw new Error("The preflight did not match the reference.");
  }
  return { source, before, consent: null, after: null };
}

export async function decide(run, consent) {
  if (run.consent !== null) throw new Error("Start a new review to change the decision.");
  if (consent === "denied") return { ...run, consent };
  if (consent !== "approved") throw new Error("Explicit approval required.");
  const { source, before } = run;
  const [a, b] = before.metadata.claims;
  if (await hash({ source, claims: [a, b] }) !== DRAFT_HASH || !(await verifyReceipt(before)).valid) {
    throw new Error("The reviewed draft changed.");
  }
  const fixed = { ...b, text: source.slice(b.start, b.end) };
  const after = await ground(source, [a, fixed], before);
  if (after.status !== "pass") throw new Error("Correction did not match the source.");
  return { ...run, consent, after };
}

export async function evidence({ source, before, consent, after }) {
  if (!(consent === "approved" && after?.status === "pass") && !(consent === "denied" && after === null)) {
    throw new Error("Decide before exporting.");
  }
  const payload = {
    source, agents: ["verification_orchestrator", "claim_and_citation_auditor"],
    consent, before, after,
  };
  return { ...payload, bundle_sha256: await hash(payload) };
}

export async function tamper(receipt) {
  const copy = structuredClone(receipt);
  const quote = copy.metadata.claims[1];
  quote.text = quote.text[0].toLowerCase() + quote.text.slice(1);
  return verifyReceipt(copy);
}

// A transport error has no receipt. Never reuse an earlier pass as the new result.
export async function checkVerifier(request) {
  try {
    const receipt = await request();
    if ((await verifyReceipt(receipt)).valid) return { status: receipt.status, receipt };
  } catch {
    // Unreachable verifier or unreadable response.
  }
  return { status: "unknown", receipt: null };
}
