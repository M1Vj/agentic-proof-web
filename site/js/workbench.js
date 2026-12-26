import { CHECKS, FREE_LIMITS, LINKS, PARTNERS, PLANNED, PROOFGATE, SAMPLES, SAMPLE_IDS } from "./capabilities.js";
import { McpError } from "./mcp-bridge.js";
import { canonicalizeJson, parseReceiptText, sha256Hex, summarizeReceipt, verifyReceipt } from "./receipts.js";
import { CallBudget, findSecret } from "./trust.js";

const MAX_LEDGER = 30;
const MAX_SOURCES = 10;
const MAX_FINDINGS_IN_RESULT = 25;
const HOSTNAME = /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;
const DNS_NAME = /^(?=.{4,253}$)(_?[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;
const SELECTOR = /^[a-z0-9]([a-z0-9._-]{0,61}[a-z0-9])?$/i;
let WORKBENCH_SEQUENCE = 0;
const WORKBENCH_NAMESPACE = (() => {
  try {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return `realm-${crypto.randomUUID()}`;
  } catch {
    // Fall through to a local entropy source in older or restricted realms.
  }
  return `realm-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
})();

const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/;

const refuse = (reason, field = "") => ({ ok: false, reason, ...(field ? { field } : {}) });
const isText = (value) => typeof value === "string" && value.trim().length > 0;
const textList = (value) => Array.isArray(value) && value.every((item) => typeof item === "string");

// ProofGate hashes the check target, excluding timestamp and baseline options.
function liveTarget(tool, args) {
  if (tool === "verify_claim_grounding") {
    return {
      normalize_whitespace: args.normalize_whitespace === true,
      sources: args.sources.map(({ id, text }) => ({ id, length: text.length, text })),
      claims: args.claims,
    };
  }
  if (tool === "verify_email_auth" && args.snapshot !== undefined) {
    return {
      domain: args.domain.trim().replace(/\.$/, "").toLowerCase(),
      mode: "snapshot",
      dkim_selectors: (args.dkim_selectors ?? []).map(selector => selector.trim()).filter(Boolean),
      snapshot: args.snapshot,
    };
  }
  return null;
}

async function fetchSample(id) {
  const response = await fetch(new URL(`../fixtures/${id}.json`, import.meta.url), { credentials: "omit" });
  if (!response.ok) throw new Error(`The sample file answered ${response.status}.`);
  return response.json();
}

export class Workbench {
  constructor({ bridge, consent, secrets = () => [], budget = new CallBudget(), loadSample = fetchSample, now = () => new Date() }) {
    this.bridge = bridge;
    this.consent = consent;
    this.secrets = secrets;
    this.budget = budget;
    this.loadSample = loadSample;
    this.now = now;
    this.ledger = [];
    this.sequence = 0;
    this.version = 0;
    this.listeners = new Set();
    this.offered = null;
    this.contextId = `${WORKBENCH_NAMESPACE}:page-${++WORKBENCH_SEQUENCE}`;
  }

  subscribe(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  changed(focusId = "") {
    this.version += 1;
    for (const listener of this.listeners) listener({ version: this.version, focusId });
  }

  entry(id) {
    return this.ledger.find((item) => item.id === id) || null;
  }

  static brief(entry) {
    return {
      receipt_id: entry.id,
      selection_ref: entry.selection_ref,
      tool: entry.receipt.tool,
      status: entry.receipt.status,
      origin: entry.origin,
      label: entry.label,
      summary: entry.receipt.summary,
      finding_ids: entry.receipt.findings.map((finding) => finding.id),
      hash_verified: entry.verification.valid,
      input_bound: entry.input_bound,
    };
  }

  static result(entry) {
    const summary = summarizeReceipt(entry.receipt);
    const findings = summary.findings.slice(0, MAX_FINDINGS_IN_RESULT);
    return {
      ok: true,
      receipt_id: entry.id,
      selection_ref: entry.selection_ref,
      origin: entry.origin,
      hash_verified: entry.verification.valid,
      input_bound: entry.input_bound,
      ...summary,
      findings,
      findings_omitted: summary.findings.length - findings.length,
    };
  }

  getState() {
    const today = this.now();
    return {
      today: today.toISOString().slice(0, 10),
      today_long: today.toLocaleDateString("en-US", { weekday: "short", year: "numeric", month: "short", day: "numeric", timeZone: "UTC" }),
      verification_service: { name: PROOFGATE.name, origin: PROOFGATE.origin, receipt_schema: PROOFGATE.receiptSchema },
      checks: CHECKS.map((check) => ({
        tool: check.tool,
        title: check.title,
        auditor: check.auditor,
        availability: check.mode === "live" ? "runs live from this page, free" : `paid on the hosted endpoint (${check.price}); this page only shows a recorded sample`,
        what_it_checks: check.blurb,
        limit: check.limit,
      })),
      not_connected_yet: PLANNED.map((server) => ({ name: server.name, auditor: server.auditor, job: server.job })),
      samples: SAMPLES.map((sample) => ({ sample_id: sample.id, tool: sample.tool, title: sample.title, recorded_from: sample.source })),
      receipts_on_page: this.ledger.map(Workbench.brief),
      where_to_run_paid_checks: { name: "ProofGate on the Apify Store", link: LINKS.apify },
      source_code: LINKS.github,
      partner_sites: PARTNERS.map((partner) => ({ name: partner.name, link: partner.link, ask_it_for: partner.askFor })),
    };
  }

  getReceipt(selectionRef) {
    const entry = this.ledger.find((item) => item.selection_ref === selectionRef);
    if (!entry) return refuse("That receipt selection is not from this page context. Read the page state and choose a current selection_ref.", "selection_ref");
    return Workbench.result(entry);
  }

  add(receipt, verification, { origin, label, args = null, input_bound = false }) {
    const id = `r${++this.sequence}`;
    const entry = { id, selection_ref: `${this.contextId}:${id}`, origin, label, receipt, verification, args, input_bound, addedAt: this.now().toISOString() };
    this.ledger.unshift(entry);
    if (this.ledger.length > MAX_LEDGER) this.ledger.length = MAX_LEDGER;
    this.changed(entry.id);
    return entry;
  }

  removeReceipt(id) {
    const before = this.ledger.length;
    this.ledger = this.ledger.filter((entry) => entry.id !== id);
    if (this.ledger.length !== before) this.changed();
    return { ok: this.ledger.length !== before };
  }

  clearReceipts() {
    this.ledger = [];
    this.changed();
    return { ok: true };
  }

  baselineIds(selectionRef, tool) {
    if (selectionRef === undefined || selectionRef === null || selectionRef === "") return { ids: null };
    const entry = this.ledger.find((item) => item.selection_ref === selectionRef);
    if (!entry) return { error: refuse(`No receipt selection ${JSON.stringify(selectionRef)} is on this page to compare with.`, "baseline_receipt_id") };
    if (entry.receipt.tool !== tool) return { error: refuse(`Receipt ${entry.id} is a ${entry.receipt.tool} receipt, so it cannot be the baseline for ${tool}.`, "baseline_receipt_id") };
    return { ids: entry.receipt.findings.map((finding) => finding.id) };
  }

  async run(tool, input, label) {
    // Snapshot mutable caller arrays before waiting for consent.
    const preview = JSON.stringify(input);
    const args = JSON.parse(preview);
    const leak = findSecret(args, this.secrets());
    if (leak) return refuse(`Nothing was sent: ${leak} contains the AI provider key saved in this tab. Remove it and try again.`);
    if (!this.budget.take()) return refuse(`Nothing was sent: this page allows ${this.budget.maxCalls} live checks per minute. Wait a moment and try again.`);
    const decision = await this.consent.request({
      url: this.bridge.url,
      purpose: `Run ${tool} on ${PROOFGATE.name}`,
      preview,
    });
    if (decision !== "allow") return refuse(`Contact with ${this.bridge.origin} was not allowed, so nothing was sent and no check ran.`);
    let reply;
    try {
      this.offered ??= (await this.bridge.listTools()).map((item) => item.name);
      if (!this.offered.includes(tool)) return refuse(`${PROOFGATE.name} does not offer ${tool} right now, so no check ran.`);
      reply = await this.bridge.callTool(tool, args);
    } catch (error) {
      if (!(error instanceof McpError)) throw error;
      if (error.code === "payment_required") {
        return refuse(`${PROOFGATE.name} did not run this check: it is a paid one on the hosted endpoint. Paid checks run through ${LINKS.apify}.`);
      }
      return refuse(`${PROOFGATE.name} did not return a receipt: ${error.message}`);
    }
    let receipt = reply.structuredContent;
    if (!receipt) {
      try {
        receipt = JSON.parse(reply.text);
      } catch {
        return refuse(`${PROOFGATE.name} answered, but not with a receipt. Nothing was recorded.`);
      }
    }
    const verification = await verifyReceipt(receipt);
    if (!verification.valid || receipt.tool !== tool) {
      return refuse(`The receipt from ${PROOFGATE.name} was discarded: ${verification.problems[0] || "it is for a different check."}`);
    }
    const target = liveTarget(tool, args);
    if (!target || receipt.target_hash !== await sha256Hex(canonicalizeJson(target))) {
      return refuse(`The receipt from ${PROOFGATE.name} was discarded because its target_hash does not match the submitted input.`);
    }
    return Workbench.result(this.add(receipt, verification, { origin: "live", label, args, input_bound: true }));
  }

  async verifyClaimGrounding(input) {
    const tool = "verify_claim_grounding";
    const sources = input?.sources;
    const claims = input?.claims;
    if (!Array.isArray(sources) || sources.length < 1 || sources.length > MAX_SOURCES) return refuse(`Give 1 to ${MAX_SOURCES} sources.`, "sources");
    const ids = new Set();
    let chars = 0;
    for (const source of sources) {
      if (!isText(source?.id) || !isText(source?.text)) return refuse("Each source needs an id and its text.", "sources");
      if (ids.has(source.id)) return refuse(`Source id ${JSON.stringify(source.id)} is used twice.`, "sources");
      ids.add(source.id);
      chars += source.text.length;
    }
    if (chars > FREE_LIMITS.maxSourceChars) {
      return refuse(`The sources hold ${chars.toLocaleString("en-US")} characters. The free check takes up to ${FREE_LIMITS.maxSourceChars.toLocaleString("en-US")}; larger ones run through ${LINKS.apify}.`, "sources");
    }
    if (!Array.isArray(claims) || claims.length < 1) return refuse("Give at least one claim to check.", "claims");
    if (claims.length > FREE_LIMITS.maxClaims) {
      return refuse(`That is ${claims.length} claims. The free check takes up to ${FREE_LIMITS.maxClaims} per call; split them, or run larger sets through ${LINKS.apify}.`, "claims");
    }
    const claimIds = new Set();
    const cleanClaims = [];
    for (const [index, claim] of claims.entries()) {
      if (!isText(claim?.verbatim_quote)) return refuse(`Claim ${index + 1} has no quote to look for.`, "claims");
      if (!ids.has(claim.source_id)) return refuse(`Claim ${index + 1} names source ${JSON.stringify(claim?.source_id)}, which is not one of the sources.`, "claims");
      const claimId = isText(claim.claim_id) ? claim.claim_id : `claim-${index + 1}`;
      if (claimIds.has(claimId)) return refuse(`Claim id ${JSON.stringify(claimId)} is used twice.`, "claims");
      claimIds.add(claimId);
      const clean = { claim_id: claimId, source_id: claim.source_id, verbatim_quote: claim.verbatim_quote };
      if (claim.expected_offset !== undefined && claim.expected_offset !== null) {
        if (!Number.isInteger(claim.expected_offset) || claim.expected_offset < 0) return refuse(`Claim ${index + 1}: expected_offset must be a whole number from 0.`, "claims");
        clean.expected_offset = claim.expected_offset;
      }
      cleanClaims.push(clean);
    }
    const args = { sources: sources.map(({ id, text }) => ({ id, text })), claims: cleanClaims };
    if (input.normalize_whitespace === true) args.normalize_whitespace = true;
    const extra = this.shared(input, tool, args);
    if (extra) return extra;
    return this.run(tool, args, isText(input.label) ? input.label : `${cleanClaims.length} claim(s) against ${sources.length} source(s)`);
  }

  async verifyEmailAuthSnapshot(input) {
    const tool = "verify_email_auth";
    const domain = String(input?.domain || "").trim().toLowerCase();
    if (!HOSTNAME.test(domain)) return refuse("Give the sending domain, such as example.com.", "domain");
    const spf = input.spf ?? [];
    const dmarc = input.dmarc ?? [];
    if (!textList(spf) || !textList(dmarc)) return refuse("spf and dmarc are lists of TXT record strings.", "spf");
    const dkimEntries = input.dkim ?? [];
    const includeEntries = input.spf_includes ?? [];
    if (!Array.isArray(dkimEntries) || !Array.isArray(includeEntries)) return refuse("dkim and spf_includes are lists.", "dkim");
    if (!spf.length && !dmarc.length && !dkimEntries.length) {
      return refuse("Paste at least one TXT record. This page checks pasted records only; a live DNS lookup is a paid check.", "spf");
    }
    if (dkimEntries.length > FREE_LIMITS.maxDkimSelectors) {
      return refuse(`The free check takes up to ${FREE_LIMITS.maxDkimSelectors} DKIM selectors.`, "dkim");
    }
    const dkim = {};
    for (const item of dkimEntries) {
      if (!SELECTOR.test(String(item?.selector || "")) || !textList(item?.records)) return refuse("Each DKIM entry needs a selector and its TXT records.", "dkim");
      if (Object.hasOwn(dkim, item.selector)) return refuse(`DKIM selector ${JSON.stringify(item.selector)} is listed twice.`, "dkim");
      dkim[item.selector] = item.records;
    }
    const spfIncludes = {};
    for (const item of includeEntries) {
      const included = String(item?.domain || "").trim().toLowerCase();
      if (!DNS_NAME.test(included) || !textList(item?.records)) return refuse("Each SPF include needs its domain and that domain's TXT records.", "spf_includes");
      if (Object.hasOwn(spfIncludes, included)) return refuse(`SPF include ${JSON.stringify(included)} is listed twice.`, "spf_includes");
      spfIncludes[included] = item.records;
    }
    const args = { domain, dkim_selectors: Object.keys(dkim), snapshot: { spf, dmarc, dkim, spf_includes: spfIncludes } };
    const extra = this.shared(input, tool, args);
    if (extra) return extra;
    return this.run(tool, args, isText(input.label) ? input.label : `Pasted records for ${domain}`);
  }

  // Adds the optional baseline and pinned timestamp. Returns a refusal, or null.
  shared(input, tool, args) {
    const baseline = this.baselineIds(input.baseline_receipt_id, tool);
    if (baseline.error) return baseline.error;
    if (baseline.ids) args.baseline_finding_ids = baseline.ids;
    else if (textList(input.baseline_finding_ids)) args.baseline_finding_ids = input.baseline_finding_ids;
    if (input.timestamp_utc !== undefined && input.timestamp_utc !== "") {
      if (!ISO_UTC.test(String(input.timestamp_utc))) return refuse("The pinned timestamp must look like 2026-12-08T00:00:00.000Z.", "timestamp_utc");
      args.timestamp_utc = input.timestamp_utc;
    }
    return null;
  }

  async showSample(sampleId) {
    if (!SAMPLE_IDS.includes(sampleId)) return refuse(`There is no sample ${JSON.stringify(sampleId)}.`, "sample_id");
    const fixture = await this.loadSample(sampleId);
    const verification = await verifyReceipt(fixture.receipt);
    if (!verification.valid) return refuse("That sample receipt does not match its hash, so it was not shown.");
    const sample = SAMPLES.find((item) => item.id === sampleId);
    const entry = this.add(fixture.receipt, verification, { origin: "recorded sample", label: sample.title, args: fixture.arguments });
    return { ...Workbench.result(entry), note: "This is a recorded sample receipt, not a check of the visitor's own material." };
  }

  async importReceipt(text) {
    const { receipt, problem } = parseReceiptText(String(text || ""));
    if (problem) return refuse(problem, "receipt");
    const verification = await verifyReceipt(receipt);
    if (!verification.valid) return { ...refuse(verification.problems.join(" "), "receipt"), verification };
    return Workbench.result(this.add(receipt, verification, { origin: "pasted", label: "Pasted receipt" }));
  }
}
