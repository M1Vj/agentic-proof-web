import { CHECKS, EXAMPLES, FREE_LIMITS, PARTNERS, PLANNED, PROOFGATE, SAMPLES } from "./capabilities.js";
import { verifyReceipt } from "./receipts.js";

const MAX_LOG_LINES = 60;
const MAX_PREVIEW_CHARS = 6000;
const TOOL_TITLES = Object.fromEntries(CHECKS.map((check) => [check.tool, check.title]));
const AGENT_NODES = {
  verification_orchestrator: "orchestrator",
  claim_and_citation_auditor: "claims",
  web_and_email_release_auditor: "release",
  supply_chain_and_filing_auditor: "supply",
};
const AGENT_LABELS = {
  orchestrator: "Orchestrator",
  claims: "Claim and citation auditor",
  release: "Web and email release auditor",
  supply: "Supply chain and filing auditor",
  atlas: "Partner agent",
};
const FIELD_TARGETS = {
  "panel-claims": { sources: "claim-source", claims: "claim-rows", baseline_receipt_id: "claim-baseline", timestamp_utc: "claim-timestamp" },
  "panel-email": { domain: "email-domain", spf: "email-spf", dkim: "email-dkim-selector-1", spf_includes: "email-include-domain", baseline_receipt_id: "email-baseline", timestamp_utc: "email-timestamp" },
  "panel-verify": { receipt: "verify-text" },
};

const $ = (id) => document.getElementById(id);
const shortHash = (hash) => (hash.length > 20 ? `${hash.slice(0, 12)}…${hash.slice(-6)}` : hash);
const clock = () => new Date().toLocaleTimeString("en-GB", { hour12: false });
const lines = (text) => text.split("\n").map((line) => line.trim()).filter(Boolean);
const plural = (count, word) => `${count} ${word}${count === 1 ? "" : "s"}`;

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === "text") node.textContent = value;
    else if (key === "class") node.className = value;
    else if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value === true ? "" : value);
  }
  node.append(...children.flat().filter((child) => child !== null && child !== undefined && child !== false));
  return node;
}

function originOf(url) {
  try {
    return new URL(url, document.baseURI).origin;
  } catch {
    return "";
  }
}

export class PageUi {
  constructor(App) {
    this.app = App;
    this.page = App.page;
    this.selected = "";
    this.exampleBaseline = null;
    this.running = new Map();
    this.origins = new Map();
    this.wireCount = 0;
    this.partnerDecisions = [];
  }

  start() {
    this.bindTabs();
    this.bindClaims();
    this.bindEmail();
    this.bindSamples();
    this.bindVerify();
    this.bindLedger();
    this.bindConsent();
    this.bindWire();
    this.bindTrust();
    this.renderStatic();
    this.page.subscribe(({ focusId }) => {
      if (focusId) this.selected = focusId;
      this.renderLedger();
    });
    this.renderLedger();
    this.page.showSample("web-release").then((result) => {
      if (!result.ok) $("hero-receipt").replaceChildren(el("p", { class: "muted", text: "The sample receipt did not load. Run a check in the workbench." }));
    }).catch(() => {
      $("hero-receipt").replaceChildren(el("p", { class: "muted", text: "The sample receipt did not load. Run a check in the workbench." }));
    });
  }


  bindTabs() {
    this.tabs = [...document.querySelectorAll('[role="tab"]')];
    for (const [index, tab] of this.tabs.entries()) {
      tab.addEventListener("click", () => this.selectTab(tab.id));
      tab.addEventListener("keydown", (event) => {
        const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
        const target = event.key === "Home" ? 0 : event.key === "End" ? this.tabs.length - 1 : step ? (index + step + this.tabs.length) % this.tabs.length : null;
        if (target === null) return;
        event.preventDefault();
        this.selectTab(this.tabs[target].id);
        this.tabs[target].focus();
      });
    }
  }

  selectTab(id) {
    for (const tab of this.tabs) {
      const on = tab.id === id;
      tab.setAttribute("aria-selected", String(on));
      tab.tabIndex = on ? 0 : -1;
      $(tab.getAttribute("aria-controls")).hidden = !on;
    }
  }


  async submit(form, work) {
    const button = form.querySelector('button[type="submit"]');
    const status = form.querySelector(".form-status");
    button.disabled = true;
    status.className = "form-status";
    status.textContent = "Working…";
    let result;
    try {
      result = await work();
    } catch (error) {
      result = { ok: false, reason: `Something went wrong on this page: ${error?.message || error}` };
    } finally {
      button.disabled = false;
    }
    if (result.ok) {
      status.textContent = `Receipt ${result.receipt_id} added: ${result.status}, ${plural(result.findings.length + result.findings_omitted, "finding")}.`;
      this.reveal();
      return;
    }
    status.className = "form-status error";
    status.textContent = result.reason;
    const target = $(FIELD_TARGETS[form.id]?.[result.field] || "");
    (target?.querySelector?.("textarea, input") || target)?.focus?.();
  }

  bindClaims() {
    const form = $("panel-claims");
    const source = $("claim-source");
    const updateSourceCount = () => {
      const count = source.value.length;
      $("claim-source-count").textContent = `${count.toLocaleString("en-US")} / ${FREE_LIMITS.maxSourceChars.toLocaleString("en-US")} characters`;
      $("claim-source-count").classList.toggle("over", count > FREE_LIMITS.maxSourceChars);
    };
    source.addEventListener("input", updateSourceCount);
    $("claim-add").addEventListener("click", () => this.addClaimRow("", true));
    $("claim-baseline").addEventListener("change", () => {
      if (!$("claim-baseline").value.startsWith("example:")) this.exampleBaseline = null;
    });
    for (const button of form.querySelectorAll("[data-example]")) {
      button.addEventListener("click", () => {
        const example = EXAMPLES[button.dataset.example];
        const args = example.arguments;
        source.value = args.sources[0].text;
        $("claim-source-id").value = args.sources[0].id;
        $("claim-timestamp").value = args.timestamp_utc;
        $("claim-normalize").checked = false;
        $("claim-rows").replaceChildren();
        for (const claim of args.claims) this.addClaimRow(claim.verbatim_quote);
        this.exampleBaseline = args.baseline_finding_ids ? { ids: args.baseline_finding_ids, title: EXAMPLES[example.baseline].title } : null;
        updateSourceCount();
        this.renderBaselines();
        form.querySelector(".form-status").textContent = example.note;
        form.querySelector(".form-status").className = "form-status";
      });
    }
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      const sourceId = $("claim-source-id").value.trim() || "source";
      const quotes = [...$("claim-rows").querySelectorAll("textarea")].map((area) => area.value).filter((quote) => quote.trim());
      const baseline = $("claim-baseline").value;
      this.submit(form, () => this.page.verifyClaimGrounding({
        sources: [{ id: sourceId, text: source.value }],
        claims: quotes.map((quote) => ({ source_id: sourceId, verbatim_quote: quote })),
        normalize_whitespace: $("claim-normalize").checked,
        timestamp_utc: $("claim-timestamp").value.trim(),
        ...(baseline.startsWith("example:") ? { baseline_finding_ids: this.exampleBaseline?.ids } : { baseline_receipt_id: baseline }),
      }));
    });
    this.addClaimRow("");
    updateSourceCount();
  }

  addClaimRow(value, focus = false) {
    const rows = $("claim-rows");
    if (rows.children.length >= FREE_LIMITS.maxClaims) return;
    const area = el("textarea", { rows: "2", spellcheck: "false", placeholder: "A quote, exactly as it should appear in the source." });
    area.value = value;
    const row = el("li", {}, area, el("button", {
      type: "button",
      class: "link",
      text: "Remove",
      onclick: () => {
        row.remove();
        if (!rows.children.length) this.addClaimRow("");
        this.syncClaimRows();
      },
    }));
    rows.append(row);
    this.syncClaimRows();
    if (focus) area.focus();
  }

  syncClaimRows() {
    const rows = [...$("claim-rows").children];
    for (const [index, row] of rows.entries()) {
      row.querySelector("textarea").setAttribute("aria-label", `Quote ${index + 1}`);
      row.querySelector("button").setAttribute("aria-label", `Remove quote ${index + 1}`);
    }
    $("claim-count").textContent = `${rows.length} / ${FREE_LIMITS.maxClaims}`;
    $("claim-add").disabled = rows.length >= FREE_LIMITS.maxClaims;
  }

  bindEmail() {
    const form = $("panel-email");
    form.querySelector("[data-example]").addEventListener("click", () => {
      const example = EXAMPLES["email-snapshot"];
      const { domain, snapshot, timestamp_utc: timestamp } = example.arguments;
      const [selector, records] = Object.entries(snapshot.dkim)[0];
      const [included, includedRecords] = Object.entries(snapshot.spf_includes)[0];
      $("email-domain").value = domain;
      $("email-spf").value = snapshot.spf.join("\n");
      $("email-dmarc").value = snapshot.dmarc.join("\n");
      $("email-dkim-selector-1").value = selector;
      $("email-dkim-record-1").value = records[0];
      $("email-dkim-selector-2").value = "";
      $("email-dkim-record-2").value = "";
      $("email-include-domain").value = included;
      $("email-include-record").value = includedRecords[0];
      $("email-timestamp").value = timestamp;
      form.querySelector(".form-status").textContent = example.note;
      form.querySelector(".form-status").className = "form-status";
    });
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      const dkim = [1, 2]
        .map((n) => ({ selector: $(`email-dkim-selector-${n}`).value.trim(), records: lines($(`email-dkim-record-${n}`).value) }))
        .filter((entry) => entry.selector || entry.records.length);
      const included = $("email-include-domain").value.trim();
      const includedRecords = lines($("email-include-record").value);
      this.submit(form, () => this.page.verifyEmailAuthSnapshot({
        domain: $("email-domain").value,
        spf: lines($("email-spf").value),
        dmarc: lines($("email-dmarc").value),
        dkim,
        spf_includes: included || includedRecords.length ? [{ domain: included, records: includedRecords }] : [],
        timestamp_utc: $("email-timestamp").value.trim(),
        baseline_receipt_id: $("email-baseline").value,
      }));
    });
  }

  bindSamples() {
    const status = $("sample-status");
    $("sample-list").replaceChildren(...SAMPLES.map((sample) => el("li", {},
      el("button", {
        type: "button",
        class: "sample",
        onclick: async () => {
          status.className = "form-status";
          status.textContent = "Loading…";
          let result;
          try {
            result = await this.page.showSample(sample.id);
          } catch (error) {
            result = { ok: false, reason: `The sample did not load: ${error?.message || error}` };
          }
          status.className = result.ok ? "form-status" : "form-status error";
          status.textContent = result.ok ? `Sample receipt ${result.receipt_id} added. It is an example, not a check of your own material.` : result.reason;
          if (result.ok) this.reveal();
        },
      },
      el("strong", { text: sample.title }),
      el("span", { class: "mono", text: sample.tool }),
      el("span", { class: "muted", text: `Recorded from the ${sample.source}` })),
    )));
  }

  bindVerify() {
    const form = $("panel-verify");
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      this.submit(form, async () => {
        const result = await this.page.importReceipt($("verify-text").value);
        if (!result.ok && result.verification?.computed) {
          return { ...result, reason: `Hash mismatch. Computed ${shortHash(result.verification.computed)}, but the receipt claims ${shortHash(String(result.verification.claimed))}. It was changed after it was issued, or it is not a ProofGate receipt.` };
        }
        return result;
      });
    });
  }


  bindLedger() {
    $("ledger-clear").addEventListener("click", () => {
      this.selected = "";
      this.page.clearReceipts();
    });
  }

  reveal() {
    const inspector = $("inspector");
    if (inspector.hidden) return;
    inspector.scrollIntoView({ block: "nearest", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    inspector.focus({ preventScroll: true });
  }

  renderLedger() {
    const entries = this.page.ledger;
    if (!entries.some((entry) => entry.id === this.selected)) this.selected = entries[0]?.id || "";
    $("ledger-empty").hidden = entries.length > 0;
    $("ledger-clear").hidden = entries.length === 0;
    $("ledger").replaceChildren(...entries.map((entry) => el("li", {},
      el("button", {
        type: "button",
        class: "ledger-row",
        "aria-current": entry.id === this.selected ? "true" : null,
        onclick: () => {
          this.selected = entry.id;
          this.renderLedger();
        },
      },
      el("span", { class: "dot", "data-status": entry.receipt.status, "aria-hidden": "true" }),
      el("span", { class: "mono id", text: entry.id }),
      el("span", { class: "what" }, el("strong", { text: TOOL_TITLES[entry.receipt.tool] || entry.receipt.tool }), el("span", { class: "muted", text: entry.label })),
      el("span", { class: "tag", "data-origin": entry.origin, text: entry.origin }),
      el("span", { class: "sr-only", text: `, ${entry.receipt.status}` })),
    )));
    this.renderBaselines();
    this.renderInspector();
    this.renderHero();
  }

  renderBaselines() {
    for (const [selectId, tool] of [["claim-baseline", "verify_claim_grounding"], ["email-baseline", "verify_email_auth"]]) {
      const select = $(selectId);
      const before = select.value;
      const options = [el("option", { value: "", text: "No comparison" })];
      const matches = this.page.ledger.filter((entry) => entry.receipt.tool === tool);
      for (const entry of matches) {
        options.push(el("option", { value: entry.id, text: `${entry.id} · ${entry.receipt.status} · ${entry.label}` }));
      }
      let preferred = before;
      if (selectId === "claim-baseline" && this.exampleBaseline) {
        const wanted = JSON.stringify(this.exampleBaseline.ids);
        const onPage = matches.find((entry) => JSON.stringify(entry.receipt.findings.map((finding) => finding.id)) === wanted);
        if (onPage) {
          preferred = onPage.id;
        } else {
          options.push(el("option", { value: "example:baseline", text: `Example · ${this.exampleBaseline.title}` }));
          preferred = "example:baseline";
        }
      }
      select.replaceChildren(...options);
      select.value = options.some((option) => option.value === preferred) ? preferred : "";
    }
  }

  renderHero() {
    const entry = this.page.ledger[0];
    if (!entry) {
      $("hero-receipt").replaceChildren(el("p", { class: "muted", text: "No receipt on the page yet." }));
      return;
    }
    const { receipt } = entry;
    $("hero-receipt").replaceChildren(
      el("p", { class: "slip-kicker", text: `${entry.origin} · ${entry.id}` }),
      el("div", { class: "slip-top" },
        el("div", {}, el("h2", { text: TOOL_TITLES[receipt.tool] || receipt.tool }), el("p", { text: receipt.summary })),
        el("span", { class: "seal", "data-status": receipt.status, text: receipt.status })),
      el("dl", { class: "slip-lines" },
        el("dt", { text: "Findings" }), el("dd", { text: String(receipt.findings.length) }),
        el("dt", { text: "Not tested" }), el("dd", { text: plural(receipt.not_tested.length, "item") }),
        el("dt", { text: "SHA-256" }), el("dd", { class: "mono", text: shortHash(receipt.receipt_sha256) })),
      el("p", { class: entry.verification.valid ? "verified" : "verified bad", text: entry.verification.valid ? "Hash recomputed in your browser: match" : "Hash does not match" }),
      el("p", {}, el("a", { href: "#inspector", text: "Inspect this receipt" })),
    );
  }

  renderInspector() {
    const inspector = $("inspector");
    const entry = this.page.ledger.find((item) => item.id === this.selected);
    inspector.hidden = !entry;
    if (!entry) {
      inspector.replaceChildren();
      return;
    }
    const { receipt, verification } = entry;
    const note = el("p", { class: "tool-note", role: "status" });
    const diff = receipt.diff_vs_baseline;
    const isLive = CHECKS.some((check) => check.tool === receipt.tool && check.mode === "live");
    inspector.setAttribute("aria-label", `Receipt ${entry.id}`);
    const parts = [
      el("p", { class: "slip-kicker", text: `${entry.origin} · ${entry.id} · ${receipt.schema_version}` }),
      el("div", { class: "slip-top" },
        el("div", {}, el("h3", { text: TOOL_TITLES[receipt.tool] || receipt.tool }), el("p", { class: "mono", text: receipt.tool }), el("p", { text: receipt.summary })),
        el("span", { class: "seal", "data-status": receipt.status, text: receipt.status })),
      entry.origin === "recorded sample" && el("p", { class: "notice", text: "A recorded sample. It shows what this check returns; it is not a result for your own site." }),
      el("dl", { class: "slip-lines" },
        el("dt", { text: "Issued" }), el("dd", { class: "mono", text: receipt.timestamp_utc }),
        el("dt", { text: "Input hash" }), el("dd", { class: "mono wrap", text: receipt.target_hash }),
        el("dt", { text: "Receipt SHA-256" }), el("dd", { class: "mono wrap", text: receipt.receipt_sha256 }),
        el("dt", { text: "Recomputed here" }), el("dd", { class: "mono wrap", text: verification.computed }),
        el("dt", { text: "Receipt integrity" }), el("dd", { class: verification.valid ? "verified" : "verified bad", text: verification.valid ? `Match, over ${verification.canonicalBytes.toLocaleString("en-US")} canonical bytes` : "No match" }),
        el("dt", { text: "Input match" }), el("dd", { text: entry.input_bound ? "Input hash matches the submitted material." : "No submitted input was verified." })),
      el("h4", { text: `Findings (${receipt.findings.length})` }),
      receipt.findings.length
        ? el("ul", { class: "findings" }, receipt.findings.map((finding) => el("li", { "data-severity": finding.severity },
          el("p", { class: "finding-head" }, el("span", { class: "sev", text: finding.severity }), el("span", { class: "mono", text: finding.id })),
          el("p", { text: finding.message }),
          finding.locator && el("p", { class: "muted mono wrap", text: finding.locator }),
          finding.remediation && el("p", { class: "fix" }, el("strong", { text: "Fix: " }), finding.remediation))))
        : el("p", { class: "muted", text: "None." }),
      diff && el("h4", { text: "Compared with the baseline" }),
      diff && el("dl", { class: "diff" }, ["new", "open", "resolved"].flatMap((kind) => [
        el("dt", { "data-kind": kind, text: `${kind} (${diff[kind].length})` }),
        el("dd", { class: "mono wrap", text: diff[kind].join(", ") || "—" }),
      ])),
      el("h4", { text: `Not tested (${receipt.not_tested.length})` }),
      receipt.not_tested.length
        ? el("ul", { class: "untested" }, receipt.not_tested.map((item) => el("li", {}, el("strong", { text: item?.item ?? "" }), el("span", { text: ` ${item?.reason ?? ""}` }))))
        : el("p", { class: "muted", text: "Nothing was left out." }),
      el("p", { class: "slip-actions" },
        el("button", { type: "button", class: "quiet small", text: "Recompute hash", onclick: () => this.recompute(entry, note) }),
        el("button", { type: "button", class: "quiet small", text: "Tamper test", onclick: () => this.tamper(entry, note) }),
        el("button", { type: "button", class: "quiet small", text: "Copy JSON", onclick: () => this.copy(entry, note) }),
        el("button", { type: "button", class: "quiet small", text: "Download", onclick: () => this.download(entry) }),
        isLive && el("button", { type: "button", class: "quiet small", text: "Use as baseline", onclick: () => this.useAsBaseline(entry) }),
        el("button", { type: "button", class: "link", text: "Remove", onclick: () => this.page.removeReceipt(entry.id) })),
      note,
      entry.args && el("details", {}, el("summary", { text: entry.input_bound ? "Submitted arguments" : "Recorded sample arguments" }), el("pre", { text: JSON.stringify(entry.args, null, 2) })),
      el("details", {}, el("summary", { text: "Receipt JSON" }), el("pre", { text: JSON.stringify(receipt, null, 2) })),
    ];
    inspector.replaceChildren(...parts.filter(Boolean));
  }

  async recompute(entry, note) {
    const fresh = await verifyReceipt(entry.receipt);
    note.className = fresh.valid ? "tool-note" : "tool-note error";
    note.textContent = fresh.valid
      ? `Recomputed at ${clock()}: ${shortHash(fresh.computed)} matches the receipt.`
      : `Recomputed at ${clock()}: ${shortHash(fresh.computed)} does not match the receipt.`;
  }

  async tamper(entry, note) {
    const flipped = entry.receipt.status === "pass" ? "fail" : "pass";
    const forged = await verifyReceipt({ ...entry.receipt, status: flipped });
    note.className = "tool-note";
    note.textContent = forged.hashMatches
      ? "The edited copy still matched. That should not happen: please report it."
      : `Changed the status to "${flipped}" in a copy. Its hash became ${shortHash(forged.computed)}, which no longer matches ${shortHash(forged.claimed)}, so the edit is caught. The copy was thrown away.`;
  }

  async copy(entry, note) {
    try {
      await navigator.clipboard.writeText(JSON.stringify(entry.receipt, null, 2));
      note.textContent = "Receipt JSON copied.";
    } catch {
      note.textContent = "The browser blocked the clipboard. Open Receipt JSON below and copy it from there.";
    }
    note.className = "tool-note";
  }

  download(entry) {
    const url = URL.createObjectURL(new Blob([`${JSON.stringify(entry.receipt, null, 2)}\n`], { type: "application/json" }));
    const link = el("a", { href: url, download: `${entry.receipt.tool}-${entry.receipt.receipt_sha256.slice(0, 12)}.json` });
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  useAsBaseline(entry) {
    const claims = entry.receipt.tool === "verify_claim_grounding";
    this.exampleBaseline = claims ? null : this.exampleBaseline;
    this.selectTab(claims ? "tab-claims" : "tab-email");
    this.renderBaselines();
    const select = $(claims ? "claim-baseline" : "email-baseline");
    select.value = entry.id;
    select.focus();
  }


  bindConsent() {
    const dialog = $("consent");
    this.page.consent.prompt = ({ origin, purpose, preview }) => new Promise((resolve) => {
      if (typeof dialog?.showModal !== "function") {
        resolve("decline");
        return;
      }
      $("consent-sentence").textContent = `This page will send the tool arguments below to ${PROOFGATE.name} to run the check. Nothing has been sent yet.`;
      $("consent-origin").textContent = origin;
      $("consent-purpose").textContent = purpose;
      // Count Unicode code points without splitting a surrogate pair at the cutoff.
      let count = 0;
      let end = 0;
      for (const char of preview) {
        if (++count <= MAX_PREVIEW_CHARS) end += char.length;
      }
      const total = count.toLocaleString("en-US");
      const limit = MAX_PREVIEW_CHARS.toLocaleString("en-US");
      const toggle = $("consent-toggle");
      const payload = $("consent-preview");
      toggle.hidden = count <= MAX_PREVIEW_CHARS;
      const render = (full) => {
        $("consent-summary").textContent = full
          ? `Tool arguments (JSON) · Showing all ${total} characters`
          : `Tool arguments (JSON) · Showing first ${limit} of ${total} characters`;
        payload.textContent = full ? preview : preview.slice(0, end);
        toggle.textContent = full ? `Show first ${limit}` : "Show full payload";
        toggle.setAttribute("aria-expanded", String(full));
        toggle.onclick = () => render(!full);
      };
      render(toggle.hidden);
      dialog.returnValue = "decline";
      dialog.addEventListener("close", () => {
        toggle.onclick = null;
        payload.textContent = "";
        resolve(dialog.returnValue);
      }, { once: true });
      dialog.showModal();
      $("consent-title").focus();
    });
    this.page.consent.onDecision = (entry) => {
      this.traceLine(`Consent for ${entry.origin}: ${entry.decision} (${entry.reason})`, entry.decision === "allow" ? "ok" : "warn");
      this.renderConsentLog();
    };
  }

  partnerDecision(info, decision) {
    const origin = info?.host || info?.peerOrigin || info?.origin || "partner site";
    this.partnerDecisions.push({ at: new Date().toISOString(), origin, purpose: "Load a partner agent network", decision: decision === "decline" ? "decline" : "allow", reason: `visitor chose ${decision || "allow"}` });
    this.traceLine(`Consent for ${origin}: ${decision || "allow"}`, decision === "decline" ? "warn" : "ok");
    this.renderConsentLog();
  }

  renderConsentLog() {
    const entries = [...this.page.consent.log, ...this.partnerDecisions].sort((a, b) => a.at.localeCompare(b.at)).slice(-20);
    $("trust-consent-empty").hidden = entries.length > 0;
    $("trust-consent").replaceChildren(...entries.map((entry) => el("li", { "data-tone": entry.decision === "allow" ? "ok" : "warn" },
      el("time", { class: "mono", text: entry.at.slice(11, 19) }),
      el("span", {}, el("strong", { text: entry.decision === "allow" ? "Allowed" : "Declined" }), ` · ${entry.origin} · ${entry.reason}`))));
  }


  bindWire() {
    this.page.bridge.onWire = (wire) => {
      this.wireCount += 1;
      $("wire-count").textContent = plural(this.wireCount, "message");
      const tool = wire.body?.params?.name ? ` ${wire.body.params.name}` : "";
      let text;
      if (wire.direction === "request") {
        text = `→ ${wire.method}${tool} · POST ${wire.url} · headers: ${wire.headers.join(", ")}`;
        this.mark("proofgate", 1);
        this.traceLine(`Page → ${PROOFGATE.name}: ${wire.method}${tool}`);
      } else if (wire.direction === "response") {
        const receiptHash = wire.body?.result?.structuredContent?.receipt_sha256;
        text = `← ${wire.method} · HTTP ${wire.status}${wire.body?.error ? ` · ${wire.body.error.message || wire.body.error}` : ""}${receiptHash ? ` · receipt ${shortHash(receiptHash)}` : ""}`;
        this.mark("proofgate", -1);
      } else {
        text = `× ${wire.method} · ${wire.message}`;
        this.mark("proofgate", -1);
      }
      this.logLine($("wire-log"), text, wire.direction === "error" || wire.status >= 400 ? "warn" : "");
    };
  }

  logLine(list, text, tone = "") {
    list.append(el("li", { "data-tone": tone || null }, el("time", { class: "mono", text: clock() }), el("span", { text })));
    while (list.children.length > MAX_LOG_LINES) list.firstElementChild.remove();
    list.scrollTop = list.scrollHeight;
  }

  traceLine(text, tone = "") {
    $("trace-empty").hidden = true;
    this.logLine($("trace-log"), text, tone);
  }

  mark(node, change) {
    const count = Math.max(0, (this.running.get(node) || 0) + change);
    this.running.set(node, count);
    const state = count > 0 ? "active" : "visited";
    for (const part of document.querySelectorAll(`[data-node="${node}"]`)) part.dataset.state = state;
    for (const edge of document.querySelectorAll(`[data-edge$=">${node}"]`)) edge.dataset.state = state;
  }

  nodeFor(event) {
    if (event.network && event.network !== "veriweb_verification") return "atlas";
    return AGENT_NODES[event.agent] || "";
  }

  engineReady(engine) {
    this.app.engine = engine;
    engine.trace.addEventListener("event", ({ detail: event }) => this.onTrace(event));
    this.renderTrust();
  }

  onTrace(event) {
    const started = event.phase === "start";
    const ended = event.phase === "end";
    if (event.kind === "run" && (started || ended)) {
      this.mark("visitor", started ? 1 : -1);
      this.traceLine(started ? "Question received" : event.status === "error" ? `Stopped: ${event.error || "error"}` : "Answer ready", ended && event.status === "error" ? "warn" : "");
    } else if (event.kind === "agent" && (started || ended)) {
      const node = this.nodeFor(event);
      if (!node) return;
      this.mark(node, started ? 1 : -1);
      const name = node === "atlas" ? `Partner agent ${event.agent}` : AGENT_LABELS[node];
      this.traceLine(started ? `${name} started` : event.status === "error" ? `${name} failed: ${event.error || "error"}` : `${name} finished`, ended && event.status === "error" ? "warn" : "");
    } else if (event.kind === "tool" && started) {
      this.traceLine(`Tool call: ${event.tool}`);
    } else if (event.kind === "remote_call" && (started || ended)) {
      this.mark("atlas", started ? 1 : -1);
      this.traceLine(started ? `Running partner network from ${event.peerOrigin} in this tab` : `Partner network ${event.status === "error" ? "failed" : "finished"}`, ended && event.status === "error" ? "warn" : "");
    } else if (event.kind === "composition_limit" || event.kind === "composition_skip") {
      this.traceLine(`Limit reached: ${event.reason || "a partner call was skipped"}`, "warn");
    }
    if (ended && event.kind === "run") this.renderTrust();
  }


  bindTrust() {
    $("trust-refresh").addEventListener("click", () => this.renderTrust());
    $("trust-forget").addEventListener("click", () => {
      window.VeriWebTabVault?.forget();
      location.reload();
    });
    const note = (url) => {
      const origin = originOf(url);
      if (!origin || origin === "null") return;
      this.origins.set(origin, (this.origins.get(origin) || 0) + 1);
    };
    try {
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) note(entry.name);
        this.renderOrigins();
      }).observe({ type: "resource", buffered: true });
    } catch {
      // Without resource timing the list shows this site only.
    }
    note(location.href);
    this.renderTrust();
    this.renderConsentLog();
  }

  routerOrigin() {
    const router = this.app.engine?.userRouter?.baseUrl || "";
    return router ? originOf(router) : "";
  }

  renderOrigins() {
    const own = location.origin;
    const router = this.routerOrigin();
    const partners = new Set(PARTNERS.map((partner) => originOf(partner.network)));
    const label = (origin) => {
      if (origin === own) return "this site's own files";
      if (origin === PROOFGATE.origin) return "verification service, after you allowed it";
      if (origin === router) return "the model provider you chose";
      if (partners.has(origin)) return "partner site, after you allowed it";
      return "other";
    };
    const rows = [...this.origins.entries()].sort((a, b) => (a[0] === own ? -1 : b[0] === own ? 1 : a[0].localeCompare(b[0])));
    $("trust-origins").replaceChildren(...rows.map(([origin, count]) => el("li", {},
      el("span", { class: "mono", text: origin }),
      el("span", { class: "muted", text: `${label(origin)} · ${plural(count, "request")}` }))));
  }

  renderTrust() {
    const vault = window.VeriWebTabVault;
    const engine = this.app.engine;
    const hasKey = this.app.secrets().length > 0 || Boolean(vault?.heldInTab());
    const router = this.routerOrigin();
    const thirdPartyScripts = [...document.scripts].filter((script) => script.src && originOf(script.src) !== location.origin).length;
    let cookies = "";
    try {
      cookies = document.cookie;
    } catch {
      cookies = "";
    }
    const facts = [
      ["AI provider key", hasKey ? "Held in this tab's session storage. It is gone when the tab closes." : "None. The workbench does not need one."],
      ["Key is sent to", hasKey ? (router ? `${router}, and nowhere else` : "The model provider you chose, and nowhere else") : "Nobody. There is no key."],
      ["Saved outside this tab", vault ? (vault.persistentCopyExists() ? "Another page on this origin saved a key profile. This page does not read it." : "Nothing. No key in local storage and none in cookies.") : "Not checked: the tab vault did not load."],
      ["Cookies set by this page", cookies ? plural(cookies.split("; ").length, "cookie") : "None"],
      ["Third-party scripts", thirdPartyScripts ? String(thirdPartyScripts) : "None. Every script comes from this site."],
      ["Private context given to agents", "Deny by default. Both allow-lists are empty, so no sly_data may pass."],
      ["Assistant", engine ? (hasKey ? "Ready" : "Loaded, waiting for a key") : "Not loaded"],
    ];
    $("trust-facts").replaceChildren(...facts.flatMap(([term, value]) => [el("dt", { text: term }), el("dd", { text: value })]));
    $("trust-forget").hidden = !hasKey;
    this.renderOrigins();
  }


  renderStatic() {
    $("planned-list").replaceChildren(...PLANNED.map((server) => el("li", {}, el("strong", { text: server.name }), el("span", { text: server.job }))));
    $("network-url").textContent = new URL("veriweb_verification", document.baseURI).href;
  }
}

export function mountPage(App) {
  const ui = new PageUi(App);
  App.ui = ui;
  ui.start();
  return ui;
}
