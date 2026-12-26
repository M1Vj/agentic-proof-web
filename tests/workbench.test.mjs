import { describe, expect, test } from "bun:test";
import { EXAMPLES, FREE_LIMITS, PLANNED, SAMPLE_IDS } from "../site/js/capabilities.js";
import { McpBridge } from "../site/js/mcp-bridge.js";
import { CallBudget, ConsentGate } from "../site/js/trust.js";
import { PageUi } from "../site/js/ui.js";
import { Workbench } from "../site/js/workbench.js";
import { readFixture, readSite, TEST_KEY } from "./helpers/harness.mjs";
import { MockMcp } from "./helpers/mock_mcp.mjs";

const DRAFT = EXAMPLES["claims-draft"].arguments;
const EMAIL = EXAMPLES["email-snapshot"].arguments;

function bench({ answer = "allow", mock = new MockMcp(), secrets = () => [], budget } = {}) {
  const prompts = [];
  const page = new Workbench({
    bridge: new McpBridge({ url: "https://service.test/mcp", fetchImpl: mock.fetchImpl }),
    consent: new ConsentGate({ ownOrigin: "https://veriweb.test", prompt: async (info) => { prompts.push(info); return answer; } }),
    secrets,
    budget,
    loadSample: readFixture,
    now: () => new Date("2026-12-08T09:30:00.000Z"),
  });
  return { page, mock, prompts };
}

const claimInput = (extra = {}) => ({
  sources: DRAFT.sources,
  claims: DRAFT.claims.map(({ source_id, verbatim_quote }) => ({ source_id, verbatim_quote })),
  timestamp_utc: DRAFT.timestamp_utc,
  ...extra,
});

const emailInput = (extra = {}) => ({
  domain: EMAIL.domain,
  spf: EMAIL.snapshot.spf,
  dmarc: EMAIL.snapshot.dmarc,
  dkim: [{ selector: "s1", records: EMAIL.snapshot.dkim.s1 }],
  spf_includes: [{ domain: "_spf.mailhost.example", records: EMAIL.snapshot.spf_includes["_spf.mailhost.example"] }],
  timestamp_utc: EMAIL.timestamp_utc,
  ...extra,
});

describe("workbench: a live check", () => {
  test("the form's input becomes the exact request the sample was recorded from", async () => {
    const { page, mock, prompts } = bench();
    const result = await page.verifyClaimGrounding(claimInput());
    expect(result.ok).toBe(true);
    expect(result.status).toBe("fail");
    expect(result.hash_verified).toBe(true);
    expect(result.input_bound).toBe(true);
    expect(page.getReceipt(result.selection_ref).input_bound).toBe(true);
    expect(page.getState().receipts_on_page[0].input_bound).toBe(true);
    expect(result.receipt_sha256).toBe((await readFixture("claims-draft")).receipt.receipt_sha256);
    expect(mock.requests.at(-1).params).toEqual({ name: "verify_claim_grounding", arguments: DRAFT });
    expect(prompts).toHaveLength(1);
    expect(prompts[0].origin).toBe("https://service.test");
    expect(JSON.parse(prompts[0].preview)).toEqual(DRAFT);
    expect(page.ledger).toHaveLength(1);
    expect(page.ledger[0].origin).toBe("live");
  });

  test("email records are sent as a snapshot, so no live DNS lookup is ever requested", async () => {
    const { page, mock } = bench();
    const result = await page.verifyEmailAuthSnapshot(emailInput());
    expect(result.ok).toBe(true);
    expect(result.input_bound).toBe(true);
    const sent = mock.requests.at(-1).params.arguments;
    expect(sent).toEqual(EMAIL);
    expect(sent.snapshot).toBeDefined();
  });

  test("distinct SPF includes keep their own records in the preview and snapshot", async () => {
    const { page, mock, prompts } = bench();
    // ProofGate core returned the same findings with this extra include, but new digests.
    const { receipt } = await readFixture("email-snapshot");
    mock.receiptFor = async () => ({
      ...receipt,
      target_hash: "f23960a52a7d1215fb8fa86a182d2ae4fa3b060cbd575e7f415f470a60b05395",
      receipt_sha256: "ef29cde387a65c146033e00387081299ea09bb204ee845f687063bb2e54d8a78",
    });
    const spf_includes = [
      { domain: " _SPF.Mailhost.Example ", records: EMAIL.snapshot.spf_includes["_spf.mailhost.example"] },
      { domain: "_spf.second.example", records: ["v=spf1 ~all"] },
    ];
    const result = await page.verifyEmailAuthSnapshot(emailInput({ spf_includes }));
    expect(result.ok).toBe(true);
    const expected = { ...EMAIL.snapshot.spf_includes, "_spf.second.example": ["v=spf1 ~all"] };
    expect(JSON.parse(prompts[0].preview).snapshot.spf_includes).toEqual(expected);
    expect(mock.requests.at(-1).params.arguments.snapshot.spf_includes).toEqual(expected);
  });

  test("a baseline receipt on the page supplies the finding IDs to compare with", async () => {
    const { page, mock } = bench();
    const first = await page.verifyClaimGrounding(claimInput());
    const fixed = EXAMPLES["claims-fixed"].arguments;
    const second = await page.verifyClaimGrounding({
      sources: fixed.sources,
      claims: fixed.claims.map(({ source_id, verbatim_quote }) => ({ source_id, verbatim_quote })),
      timestamp_utc: fixed.timestamp_utc,
      baseline_receipt_id: first.selection_ref,
    });
    expect(mock.requests.at(-1).params.arguments).toEqual(fixed);
    expect(second.diff_vs_baseline).toEqual({ new: [], open: [], resolved: ["FABRICATED_QUOTE:claim-3"] });
    expect(page.getState().receipts_on_page.map((entry) => entry.receipt_id)).toEqual([second.receipt_id, first.receipt_id]);
  });

  test("a baseline of another check, or one that is not on the page, is refused", async () => {
    const { page, mock } = bench();
    const email = await page.verifyEmailAuthSnapshot(emailInput());
    const before = mock.requests.length;
    expect((await page.verifyClaimGrounding(claimInput({ baseline_receipt_id: email.selection_ref }))).field).toBe("baseline_receipt_id");
    expect((await page.verifyClaimGrounding(claimInput({ baseline_receipt_id: "r99" }))).field).toBe("baseline_receipt_id");
    expect(mock.requests.length).toBe(before);
  });

  test("a baseline selection from another workbench is refused even when both ledgers start at r1", async () => {
    const { page } = bench();
    const other = bench().page;
    const local = await page.showSample("claims-draft");
    const remote = await other.showSample("claims-draft");
    expect(local.receipt_id).toBe("r1");
    expect(remote.receipt_id).toBe("r1");
    expect(local.selection_ref).not.toBe(remote.selection_ref);
    const result = await page.verifyClaimGrounding(claimInput({ baseline_receipt_id: remote.selection_ref }));
    expect(result.field).toBe("baseline_receipt_id");
  });
});

describe("workbench: consent and credential isolation", () => {
  test("consent shows the exact arguments, expands long Unicode previews and resets for the next prompt", async () => {
    const html = await readSite("index.html");
    const nodes = new Map([...html.matchAll(/id="(consent[\w-]*)"/g)].map(([, id]) => [id, {}]));
    const get = id => nodes.get("consent" + id);
    const previous = globalThis.document;
    globalThis.document = { getElementById: id => nodes.get(id) };
    try {
      const { page } = bench();
      const dialog = get("");
      Object.assign(dialog, { showModal() {}, addEventListener(type, fn) { this[type] = fn; } });
      get("-toggle").setAttribute = (name, value) => { get("-toggle")[name] = value; };
      get("-title").focus = () => {};
      new PageUi({ page }).bindConsent();
      const preview = JSON.stringify("a".repeat(5998) + "🌿tail");
      const pending = page.consent.prompt({ preview });
      const toggle = get("-toggle");
      expect(get("-summary").textContent).toContain("Showing first 6,000 of 6,005 characters");
      expect(get("-preview").textContent).toBe(preview.slice(0, -5));
      expect(toggle.hidden).toBe(false);
      expect(toggle["aria-expanded"]).toBe("false");
      expect(toggle.textContent).toBe("Show full payload");
      toggle.onclick();
      expect(toggle["aria-expanded"]).toBe("true");
      expect(get("-preview").textContent).toBe(preview);
      expect(get("-summary").textContent).not.toContain("Showing first");
      toggle.onclick();
      expect(get("-preview").textContent).toBe(preview.slice(0, -5));
      dialog.close();
      expect(await pending).toBe("decline");
      expect(get("-preview").textContent).toBe("");
      const short = JSON.stringify("b".repeat(5998));
      const next = page.consent.prompt({ preview: short });
      expect(get("-preview").textContent).toBe(short);
      expect(toggle.hidden).toBe(true);
      expect(get("-summary").textContent).not.toContain("Showing first");
      dialog.close();
      await next;
    } finally {
      if (previous === undefined) delete globalThis.document;
      else globalThis.document = previous;
    }
  });

  test("the submitted records cannot change while consent is pending", async () => {
    const { page, mock, prompts } = bench();
    const input = structuredClone(emailInput());
    const pending = page.verifyEmailAuthSnapshot(input);
    input.spf.push("unreviewed record");
    expect((await pending).input_bound).toBe(true);
    expect(mock.requests.at(-1).params.arguments).toEqual(JSON.parse(prompts[0].preview));
    expect(page.ledger[0].args).toEqual(EMAIL);
  });

  test("when the visitor declines, nothing is sent", async () => {
    const { page, mock } = bench({ answer: "decline" });
    const result = await page.verifyClaimGrounding(claimInput());
    expect(result.ok).toBe(false);
    expect(result.reason).toMatch(/nothing was sent/);
    expect(mock.requests).toHaveLength(0);
    expect(page.ledger).toHaveLength(0);
  });

  test("with no consent interface, nothing is sent", async () => {
    const mock = new MockMcp();
    const page = new Workbench({ bridge: new McpBridge({ url: "https://service.test/mcp", fetchImpl: mock.fetchImpl }), consent: new ConsentGate() });
    expect((await page.verifyClaimGrounding(claimInput())).ok).toBe(false);
    expect(mock.requests).toHaveLength(0);
  });

  test("input that contains the visitor's provider key is refused before the consent prompt", async () => {
    const { page, mock, prompts } = bench({ secrets: () => [TEST_KEY] });
    const leaky = claimInput({ sources: [{ id: "changelog", text: `debug dump: ${TEST_KEY}` }] });
    const result = await page.verifyClaimGrounding(leaky);
    expect(result.ok).toBe(false);
    expect(result.reason).toMatch(/AI provider key/);
    expect(result.reason).not.toContain(TEST_KEY);
    expect(prompts).toHaveLength(0);
    expect(mock.requests).toHaveLength(0);
    const email = await page.verifyEmailAuthSnapshot(emailInput({ spf: [`v=spf1 ${TEST_KEY}`] }));
    expect(email.ok).toBe(false);
    expect(mock.requests).toHaveLength(0);
  });

  test("with a key in the tab, an ordinary check still sends no trace of it", async () => {
    const { page, mock } = bench({ secrets: () => [TEST_KEY] });
    expect((await page.verifyClaimGrounding(claimInput())).ok).toBe(true);
    expect(mock.requests.length).toBeGreaterThan(0);
    for (const request of mock.requests) {
      expect(request.raw).not.toContain(TEST_KEY);
      expect(JSON.stringify(request.headers)).not.toContain(TEST_KEY);
      expect(request.headers.authorization).toBeUndefined();
      expect(request.headers.cookie).toBeUndefined();
    }
  });
});

describe("workbench: fail closed", () => {
  test("a stale passing receipt cannot validate a changed quote", async () => {
    const { page } = bench();
    const fixed = structuredClone(EXAMPLES["claims-fixed"].arguments);
    const first = await page.verifyClaimGrounding(fixed);
    expect(first.status).toBe("pass");
    fixed.claims[0].verbatim_quote += " changed";
    const stale = await page.verifyClaimGrounding(fixed);
    expect(stale.ok).toBe(false);
    expect(stale.reason).toContain("target_hash");
    expect(page.ledger.map(entry => entry.id)).toEqual([first.receipt_id]);
  });

  test("an intact email receipt for a different snapshot is discarded", async () => {
    const { page } = bench();
    const stale = await page.verifyEmailAuthSnapshot(emailInput({ spf: ["v=spf1 -all"] }));
    expect(stale.ok).toBe(false);
    expect(stale.reason).toContain("target_hash");
    expect(page.ledger).toHaveLength(0);
  });

  test("a receipt whose hash does not match is discarded", async () => {
    const { page } = bench({ mock: new MockMcp({ tamper: true }) });
    const result = await page.verifyClaimGrounding(claimInput());
    expect(result.ok).toBe(false);
    expect(result.reason).toMatch(/discarded/);
    expect(page.ledger).toHaveLength(0);
  });

  test("a check the service does not offer is not called", async () => {
    const { page, mock } = bench({ mock: new MockMcp({ tools: ["verify_email_auth"] }) });
    const result = await page.verifyClaimGrounding(claimInput());
    expect(result.ok).toBe(false);
    expect(result.reason).toMatch(/does not offer verify_claim_grounding/);
    expect(mock.methods).not.toContain("tools/call");
  });

  test("an unreachable service is reported, and nothing is recorded", async () => {
    const page = new Workbench({
      bridge: new McpBridge({ url: "https://service.test/mcp", fetchImpl: () => Promise.reject(new TypeError("fetch failed")) }),
      consent: new ConsentGate({ prompt: async () => "allow" }),
    });
    const result = await page.verifyClaimGrounding(claimInput());
    expect(result.ok).toBe(false);
    expect(result.reason).toMatch(/Could not reach https:\/\/service\.test/);
    expect(page.ledger).toHaveLength(0);
  });

  test("the per-minute budget stops a runaway caller before any request", async () => {
    const { page, mock } = bench({ budget: new CallBudget({ maxCalls: 2 }) });
    expect((await page.verifyClaimGrounding(claimInput())).ok).toBe(true);
    expect((await page.verifyClaimGrounding(claimInput())).ok).toBe(true);
    const calls = mock.methods.filter((method) => method === "tools/call").length;
    const third = await page.verifyClaimGrounding(claimInput());
    expect(third.ok).toBe(false);
    expect(third.reason).toMatch(/2 live checks per minute/);
    expect(mock.methods.filter((method) => method === "tools/call").length).toBe(calls);
  });
});

describe("workbench: input limits", () => {
  const refusals = [
    ["no sources", { sources: [] }, "sources"],
    ["a source with no text", { sources: [{ id: "a", text: "  " }] }, "sources"],
    ["a repeated source id", { sources: [{ id: "a", text: "x" }, { id: "a", text: "y" }] }, "sources"],
    ["too much source text", { sources: [{ id: "changelog", text: "x".repeat(FREE_LIMITS.maxSourceChars + 1) }] }, "sources"],
    ["no claims", { claims: [] }, "claims"],
    ["too many claims", { claims: Array.from({ length: FREE_LIMITS.maxClaims + 1 }, () => ({ source_id: "changelog", verbatim_quote: "q" })) }, "claims"],
    ["an empty quote", { claims: [{ source_id: "changelog", verbatim_quote: "" }] }, "claims"],
    ["an unknown source id", { claims: [{ source_id: "other", verbatim_quote: "q" }] }, "claims"],
    ["a repeated claim id", { claims: [{ claim_id: "c", source_id: "changelog", verbatim_quote: "q" }, { claim_id: "c", source_id: "changelog", verbatim_quote: "r" }] }, "claims"],
    ["a negative offset", { claims: [{ source_id: "changelog", verbatim_quote: "q", expected_offset: -1 }] }, "claims"],
    ["a malformed timestamp", { timestamp_utc: "yesterday" }, "timestamp_utc"],
  ];
  for (const [label, change, field] of refusals) {
    test(`claim grounding refuses ${label} without contacting the service`, async () => {
      const { page, mock, prompts } = bench();
      const result = await page.verifyClaimGrounding(claimInput(change));
      expect(result.ok).toBe(false);
      expect(result.field).toBe(field);
      expect(prompts).toHaveLength(0);
      expect(mock.requests).toHaveLength(0);
    });
  }

  const include = { domain: "_spf.first.example", records: ["v=spf1 -all"] };
  const emailRefusals = [
    ["a missing domain", { domain: "" }, "domain"],
    ["a URL instead of a domain", { domain: "https://example.com/path" }, "domain"],
    ["no records at all", { spf: [], dmarc: [], dkim: [] }, "spf"],
    ["records that are not strings", { spf: [1] }, "spf"],
    ["too many DKIM selectors", { dkim: [1, 2, 3].map((n) => ({ selector: `s${n}`, records: ["v=DKIM1; p=abc"] })) }, "dkim"],
    ["a bad DKIM selector", { dkim: [{ selector: "bad selector", records: [] }] }, "dkim"],
    ["a repeated DKIM selector", { dkim: [{ selector: "s1", records: ["a"] }, { selector: "s1", records: ["b"] }] }, "dkim"],
    ["an SPF include with no domain", { spf_includes: [{ domain: "", records: ["v=spf1 -all"] }] }, "spf_includes"],
    ["a repeated SPF include", { spf_includes: [include, { domain: include.domain, records: ["v=spf1 ~all"] }] }, "spf_includes"],
    ["a repeated SPF include after normalization", { spf_includes: [include, { domain: " _SPF.First.Example ", records: ["v=spf1 ~all"] }] }, "spf_includes"],
  ];
  for (const [label, change, field] of emailRefusals) {
    test(`email authentication refuses ${label} without contacting the service`, async () => {
      const { page, mock, prompts } = bench();
      const result = await page.verifyEmailAuthSnapshot(emailInput(change));
      expect(result.ok).toBe(false);
      expect(result.field).toBe(field);
      expect(prompts).toHaveLength(0);
      expect(mock.requests).toHaveLength(0);
    });
  }

  test("missing or malformed input never throws", async () => {
    const { page } = bench();
    for (const input of [undefined, null, {}, "text", 5]) {
      expect((await page.verifyClaimGrounding(input)).ok).toBe(false);
      expect((await page.verifyEmailAuthSnapshot(input)).ok).toBe(false);
    }
  });
});

describe("workbench: samples, pasted receipts and state", () => {
  test("every sample loads, verifies and is labelled as a sample", async () => {
    const { page, mock } = bench();
    for (const id of SAMPLE_IDS) {
      const result = await page.showSample(id);
      expect(result.ok).toBe(true);
      expect(result.origin).toBe("recorded sample");
      expect(result.input_bound).toBe(false);
      expect(result.note).toMatch(/not a check of the visitor's own material/);
    }
    expect(mock.requests).toHaveLength(0);
    expect((await page.showSample("../../etc/passwd")).ok).toBe(false);
    expect((await page.showSample("unknown")).field).toBe("sample_id");
  });

  test("a sample whose file was altered is not shown", async () => {
    const page = new Workbench({
      bridge: new McpBridge({ url: "https://service.test/mcp" }),
      consent: new ConsentGate(),
      loadSample: async (id) => {
        const fixture = await readFixture(id);
        return { ...fixture, receipt: { ...fixture.receipt, status: "pass" } };
      },
    });
    expect((await page.showSample("web-release")).ok).toBe(false);
    expect(page.ledger).toHaveLength(0);
  });

  test("a pasted receipt is added only when its hash verifies", async () => {
    const { page } = bench();
    const { receipt } = await readFixture("merchant-feed");
    const pasted = await page.importReceipt(JSON.stringify(receipt));
    expect(pasted.ok).toBe(true);
    expect(pasted.hash_verified).toBe(true);
    expect(pasted.input_bound).toBe(false);
    const forged = await page.importReceipt(JSON.stringify({ ...receipt, status: "pass" }));
    expect(forged.ok).toBe(false);
    expect(forged.verification.computed).not.toBe(receipt.receipt_sha256);
    expect((await page.importReceipt("nonsense")).ok).toBe(false);
    expect(page.ledger).toHaveLength(1);
    expect(page.ledger[0].origin).toBe("pasted");
  });

  test("the state says plainly what runs live, what is paid and what is not connected", async () => {
    const { page } = bench();
    const state = page.getState();
    expect(state.today).toBe("2026-12-08");
    expect(state.checks.filter((check) => check.availability.startsWith("runs live")).map((check) => check.tool)).toEqual(["verify_claim_grounding", "verify_email_auth"]);
    expect(state.checks.filter((check) => check.availability.startsWith("paid")).length).toBe(3);
    expect(state.not_connected_yet.map((server) => server.name)).toEqual(PLANNED.map((server) => server.name));
    expect(state.samples.map((sample) => sample.sample_id)).toEqual(SAMPLE_IDS);
    expect(JSON.stringify(state).length).toBeLessThan(64_000);
  });

  test("the ledger keeps the newest 30 receipts and notifies listeners", async () => {
    const { page } = bench();
    const seen = [];
    const stop = page.subscribe((change) => seen.push(change.focusId));
    for (let index = 0; index < 32; index += 1) await page.showSample("hreflang");
    expect(page.ledger).toHaveLength(30);
    expect(page.ledger[0].id).toBe("r32");
    expect(seen).toHaveLength(32);
    expect(page.getReceipt("r1").ok).toBe(false);
    const newest = page.getState().receipts_on_page.find((item) => item.receipt_id === "r32");
    expect(page.getReceipt(newest.selection_ref).ok).toBe(true);
    expect(page.removeReceipt("r32").ok).toBe(true);
    expect(page.removeReceipt("r32").ok).toBe(false);
    stop();
    page.clearReceipts();
    expect(page.ledger).toHaveLength(0);
    expect(seen).toHaveLength(33);
  });
});
