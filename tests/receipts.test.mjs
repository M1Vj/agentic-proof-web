import { describe, expect, test } from "bun:test";
import { EXAMPLES, SAMPLES, SAMPLE_IDS } from "../site/js/capabilities.js";
import { canonicalizeJson, parseReceiptText, receiptShapeProblems, sha256Hex, summarizeReceipt, verifyReceipt } from "../site/js/receipts.js";
import { readFixture } from "./helpers/harness.mjs";

describe("receipt hashing", () => {
  test("canonical JSON sorts keys at every depth and keeps array order", () => {
    expect(canonicalizeJson({ b: 1, a: { d: [3, { z: 1, y: 2 }], c: null } })).toBe('{"a":{"c":null,"d":[3,{"y":2,"z":1}]},"b":1}');
  });

  test("SHA-256 matches a known vector", async () => {
    expect(await sha256Hex("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });

  test("every recorded sample verifies against its own hash", async () => {
    expect(SAMPLE_IDS.length).toBe(6);
    for (const sample of SAMPLES) {
      const fixture = await readFixture(sample.id);
      const verdict = await verifyReceipt(fixture.receipt);
      expect(verdict.problems).toEqual([]);
      expect(verdict.valid).toBe(true);
      expect(verdict.computed).toBe(fixture.receipt.receipt_sha256);
      expect(fixture.receipt.tool).toBe(sample.tool);
      expect(fixture.receipt.schema_version).toBe("proofgate_receipt_v1");
      expect(Array.isArray(fixture.receipt.not_tested)).toBe(true);
    }
  });

  test("the workbench examples are the exact requests the free samples were recorded from", async () => {
    for (const [id, example] of Object.entries(EXAMPLES)) {
      const fixture = await readFixture(id);
      expect(fixture.arguments).toEqual(example.arguments);
      expect(fixture.tool).toBe(example.tool);
    }
  });

  test("the corrected draft reports the earlier finding as resolved", async () => {
    const draft = (await readFixture("claims-draft")).receipt;
    const fixed = (await readFixture("claims-fixed")).receipt;
    expect(draft.status).toBe("fail");
    expect(draft.findings.map((finding) => finding.id)).toEqual(["FABRICATED_QUOTE:claim-3"]);
    expect(draft.diff_vs_baseline).toBeNull();
    expect(fixed.status).toBe("pass");
    expect(fixed.diff_vs_baseline).toEqual({ new: [], open: [], resolved: ["FABRICATED_QUOTE:claim-3"] });
  });

  test("changing any field breaks the hash", async () => {
    const { receipt } = await readFixture("web-release");
    const edits = [
      { ...receipt, status: "pass" },
      { ...receipt, summary: `${receipt.summary} ` },
      { ...receipt, findings: receipt.findings.slice(1) },
      { ...receipt, not_tested: [] },
      { ...receipt, timestamp_utc: "2026-12-09T00:00:00.000Z" },
      { ...receipt, extra: true },
    ];
    for (const edited of edits) {
      const verdict = await verifyReceipt(edited);
      expect(verdict.valid).toBe(false);
      expect(verdict.computed).not.toBe(receipt.receipt_sha256);
    }
  });

  test("a document that is not a receipt is reported, not hashed", async () => {
    for (const value of [null, [], "text", {}, { schema_version: "other" }, { schema_version: "proofgate_receipt_v1" }]) {
      expect(receiptShapeProblems(value).length).toBeGreaterThan(0);
      expect((await verifyReceipt(value)).valid).toBe(false);
    }
  });

  test("pasted text is accepted as a bare receipt or as an MCP tool result", async () => {
    const { receipt } = await readFixture("hreflang");
    expect(parseReceiptText(JSON.stringify(receipt)).receipt).toEqual(receipt);
    expect(parseReceiptText(JSON.stringify({ structuredContent: receipt })).receipt).toEqual(receipt);
    expect(parseReceiptText(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { structuredContent: receipt } })).receipt).toEqual(receipt);
    expect(parseReceiptText("{not json").problem).toMatch(/not valid JSON/);
  });

  test("the summary counts findings by severity", async () => {
    const { receipt } = await readFixture("web-release");
    const summary = summarizeReceipt(receipt);
    expect(summary.finding_counts).toEqual({ error: 3, warning: 3, info: 0 });
    expect(summary.findings).toHaveLength(6);
    expect(summary.not_tested).toEqual(receipt.not_tested);
  });
});
