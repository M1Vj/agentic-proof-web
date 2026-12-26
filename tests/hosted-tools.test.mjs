import { expect, test } from "bun:test";
import { runInNewContext } from "node:vm";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { PLANNED } from "../site/js/capabilities.js";

const page = readFileSync(new URL("../site/tools/index.html", import.meta.url), "utf8");
const home = readFileSync(new URL("../site/index.html", import.meta.url), "utf8");
// Public Apify GET /v2/acts/m1vj~{name}-mcp, pricingInfos[].pricingPerEvent
// actorChargeEvents, checked on 2026-12-15. Use APIFY_PRICES_LIVE=1 to refresh verification.
const prices = {
  citepulse: ["citation-verify", 0.01],
  proofgate: ["grounding-check", 0.005],
  edgarpulse: ["sec-filings-lookup", 0.01],
  pkgguard: ["package-audit", 0.005],
  stacklens: ["ai-readiness-check", 0.005],
};

const citepulseListPrice = ["reference-list-audit", 0.02];

const events = {
  citepulse: ["citation-verify", "paper-search", "citation-graph", "reference-list-audit"],
  proofgate: ["grounding-check", "email-auth-check", "web-release-check", "hreflang-cluster", "merchant-feed-check"],
  edgarpulse: ["sec-filings-lookup", "sec-xbrl-financials", "sec-8k-events", "gleif-lei-verify"],
  pkgguard: ["package-audit", "sbom-audit", "osv-batch-check", "package-compare"],
  stacklens: ["tech-stack-check", "ai-readiness-check", "email-domain-check", "security-headers-check"],
};

// Exercise the same pure builders as the static page, without granting a DOM or network.
const source = page.split("const tasks = ")[1].split("const drafts =")[0];
const { tasks, parseReferenceList } = runInNewContext(
  "const tasks = " + source + "\n({ tasks, parseReferenceList })",
  {},
  { timeout: 1000 },
);
function build(name, overrides) {
  const task = tasks[name];
  const values = Object.fromEntries(task.fields.map(f => [f.key, f.example]));
  return task.build({ ...values, ...overrides }, field => { throw Error(field); });
}

test("normalize real identifiers and reject malformed requests", () => {
  expect(build("edgarpulse", { company: "cik0000320193" }).ticker_or_cik).toBe("CIK0000320193");
  expect(build("citepulse", { doi: "https://doi.org/10.1038/nature14539" }).doi).toBe("10.1038/nature14539");
  for (const [name, field, value] of [
    ["edgarpulse", "company", "CIK000"], ["edgarpulse", "count", "101"],
    ["citepulse", "doi", "https://doi.org/10.1234/../foo"], ["citepulse", "doi", "wrong"],
    ["pkgguard", "version", "^1.0.0"], ["pkgguard", "pkg", "file:local"],
    ["stacklens", "html", "https://example.org"],
  ]) expect(() => build(name, { [field]: value })).toThrow(field);
  const request = build("proofgate", { source: "🌿 Open", quote: "Open" });
  expect(request.normalize_whitespace).toBe(false);
  expect(request.sources[0].text.indexOf(request.claims[0].verbatim_quote)).toBe(3);
});

test("the builder script can run under the locked content policy", () => {
  const js = page.match(/<script>([\s\S]*?)<\/script>/)[1];
  const hash = createHash("sha256").update(js).digest("base64");
  expect(page).toContain("script-src 'sha256-" + hash + "'");
  expect(page).toContain("default-src 'none'");
});

test("the quote task identifies free receipt and local paths", () => {
  expect(page).toContain('href="../#free-checks"');
  expect(home).toContain('id="free-checks"');
  expect(page).toContain("Exact matching is free here");
  expect(page).toContain("$('free-route').hidden = current !== 'proofgate'");
});

test("the hosted price names the additional platform cost beside the event rate", () => {
  expect(page).toContain('id="price"></strong> / event, plus Apify platform usage');
});

for (const [name, [event, usd]] of Object.entries(prices)) {
  test(name + " links to the intended Actor and lists its verified event price", async () => {
    const url = "https://apify.com/m1vj/" + name + "-mcp";
    expect(page).toContain('id="store-' + name + '" href="' + url + '"');
    expect(tasks[name].event).toBe(event);
    expect(tasks[name].price).toBe(usd.toFixed(3));
    expect(build(name, {})).toBeDefined();
    if (process.env.APIFY_PRICES_LIVE === "1") {
      const response = await fetch("https://api.apify.com/v2/acts/m1vj~" + name + "-mcp", {
        signal: AbortSignal.timeout(8000),
      });
      expect(response.ok).toBe(true);
      const actor = (await response.json()).data;
      expect(actor.isPublic).toBe(true);
      const active = actor.pricingInfos.filter(p => Date.parse(p.startedAt) <= Date.now()
        && (!p.endedAt || Date.parse(p.endedAt) > Date.now())).at(-1);
      const charges = active.pricingPerEvent.actorChargeEvents;
      expect(Object.keys(charges).sort()).toEqual([...events[name]].sort());
      expect(charges[event].eventPriceUsd).toBe(usd);
    }
  }, 10000);
}

function buildReferences(references) {
  const mode = tasks.citepulse.modes.references;
  const errors = [];
  const result = mode.build({ references }, (field, reason) => {
    errors.push({ field, reason });
  });
  return { result, errors };
}

test("citepulse DOI list mode normalizes DOIs, preserves optional titles, and enforces 1–25 bounds", () => {
  const mode = tasks.citepulse.modes.references;
  expect(Object.keys(tasks)).toEqual(["citepulse", "proofgate", "edgarpulse", "pkgguard", "stacklens"]);
  expect(mode.tool).toBe("check_reference_list");
  expect(mode.fields[0].label).toContain("paste two spreadsheet columns");
  expect(mode.sample.references[0].flags).toContain("title_mismatch");
  expect(mode.event).toBe(citepulseListPrice[0]);
  expect(mode.price).toBe(citepulseListPrice[1].toFixed(3));

  const sample = buildReferences(mode.fields[0].example);
  expect(sample.errors).toEqual([]);
  expect(sample.result).toEqual({
    references: [
      { doi: "10.1038/nature14539", title: "Deep learning" },
      { doi: "10.1038/nature12373" },
    ],
  });

  const normalized = buildReferences([
    "",
    "  DOI: 10.1038/NATURE14539.  \t  Deep learning  ",
    "http://dx.doi.org/10.1038%2Fnature12373;,\t   ",
    "https://doi.org/10.1038/nature14539",
    "  ",
  ].join("\r\n"));
  expect(normalized.errors).toEqual([]);
  expect(normalized.result).toEqual({
    references: [
      { doi: "10.1038/nature14539", title: "Deep learning" },
      { doi: "10.1038/nature12373" },
      { doi: "10.1038/nature14539" },
    ],
  });

  const one = buildReferences("10.1038/nature14539");
  expect(one.errors).toEqual([]);
  expect(one.result.references).toHaveLength(1);

  const twentyFive = buildReferences(
    Array.from({ length: 25 }, (_, i) => `10.1038/nature${10000 + i}`).join("\n"),
  );
  expect(twentyFive.errors).toEqual([]);
  expect(twentyFive.result.references).toHaveLength(25);

  const twentySix = buildReferences(
    Array.from({ length: 26 }, (_, i) => `10.1038/nature${10000 + i}`).join("\n"),
  );
  expect(twentySix.errors).toHaveLength(1);
  expect(twentySix.errors[0].field).toBe("references");
  expect(twentySix.errors[0].reason).toContain("26 references entered");
  expect(twentySix.errors[0].reason).toContain("maximum 25 per event");
  expect(twentySix.errors[0].reason).toContain("line 26");

  const twentySixWithBlank = buildReferences(
    ["10.1038/nature10000", "", ...Array.from({ length: 25 }, (_, i) => `10.1038/nature${10001 + i}`)].join("\n"),
  );
  expect(twentySixWithBlank.errors).toHaveLength(1);
  expect(twentySixWithBlank.errors[0].reason).toContain("line 27");
});

test("citepulse DOI list mode reports clear line-numbered errors without silent truncation or dropped rows", () => {
  expect(buildReferences("  \n\t\n ").errors[0]?.reason).toContain("1 to 25");

  const cases = [
    ["10.1038/nature14539\n\nwrong", "Line 3:"],
    ["https://doi.org/10.1038/nature14539?utm=1", "Line 1:"],
    ["https://doi.org/10.1038/nature14539#sec1", "Line 1:"],
    ["https://doi.org/10.1234/../foo", "Line 1:"],
    ["https://doi.org/10.1234/%2e%2e/foo", "Line 1:"],
    ["10.1234/./foo", "Line 1:"],
    ["https://doi.org/10.1234/%E0%A4%A", "Line 1:"],
    ["10.1234/foo\\bar", "Line 1:"],
    ["10.1234/foo bar", "Line 1:"],
    ["10.1038/nature14539\n\tOrphan title", "Line 2: missing DOI before the tab."],
    ["10.1038/nature14539\tDeep learning\t2015", "Line 1: use at most one tab"],
    ["10.1038/nature14539\t" + "a".repeat(501), "Line 1: shorten the title to 500"],
    ["10.1038/nature14539\tBad\u0007title", "Line 1: remove control characters from the title."],
    ["10.1038/nature14539\u0007", "Line 1: remove control characters from the DOI."],
    ["10.1038/nature14539\tBad\uD800title", "Line 1: remove control characters from the title."],
    ["https://doi.org/10.1234/" + "a".repeat(520), "Line 1: shorten the DOI or URL to 542"],
    ["https://doi.org/10.1234/" + "a".repeat(505), "Line 1:"],
  ];
  for (const [input, expected] of cases) {
    const { errors } = buildReferences(input);
    expect(errors).toHaveLength(1);
    expect(errors[0].reason).toContain(expected);
  }

  const combined = buildReferences([
    "10.1038/nature10000",
    "10.1038/nature10001",
    "not-a-doi",
    ...Array.from({ length: 23 }, (_, i) => `10.1038/nature${10003 + i}`),
  ].join("\n"));
  expect(combined.errors).toHaveLength(1);
  expect(combined.errors[0].reason).toContain("26 references entered");
  expect(combined.errors[0].reason).toContain("Line 3:");

  const manyBad = buildReferences(["bad1", "bad2", "bad3", "bad4", "bad5"].join("\n"));
  expect(manyBad.errors).toHaveLength(1);
  expect(manyBad.errors[0].reason).toContain("Line 1:");
  expect(manyBad.errors[0].reason).toContain("Line 2:");
  expect(manyBad.errors[0].reason).toContain("Line 3:");
  expect(manyBad.errors[0].reason).toContain("+2 more lines with errors");
});

test("citepulse DOI list price matches live Apify pricing when enabled", async () => {
  const [event, usd] = citepulseListPrice;
  expect(tasks.citepulse.modes.references.event).toBe(event);
  expect(tasks.citepulse.modes.references.price).toBe(usd.toFixed(3));
  expect(page).toContain("One reference-list-audit event costs $0.020 for up to 25 references.");
  if (process.env.APIFY_PRICES_LIVE === "1") {
    const response = await fetch("https://api.apify.com/v2/acts/m1vj~citepulse-mcp", {
      signal: AbortSignal.timeout(8000),
    });
    expect(response.ok).toBe(true);
    const actor = (await response.json()).data;
    const active = actor.pricingInfos.filter(p => Date.parse(p.startedAt) <= Date.now()
      && (!p.endedAt || Date.parse(p.endedAt) > Date.now())).at(-1);
    expect(active.pricingPerEvent.actorChargeEvents[event].eventPriceUsd).toBe(usd);
  }
}, 10000);

function bootBuilder(initialHash = "") {
  const js = page.match(/<script>([\s\S]*?)<\/script>/)[1];
  const byId = new Map();
  const makeEl = (tag, id = "") => {
    const attrs = new Map();
    const listeners = new Map();
    const el = {
      tagName: tag.toUpperCase(),
      namespaceURI: "http://www.w3.org/1999/xhtml",
      _id: "",
      get id() { return this._id; },
      set id(v) {
        if (this._id) byId.delete(this._id);
        this._id = v;
        if (v) byId.set(v, this);
      },
      className: "",
      value: "",
      textContent: "",
      href: "",
      download: "",
      hidden: false,
      disabled: false,
      required: false,
      open: false,
      dataset: {},
      children: [],
      options: [],
      focused: false,
      setAttribute(name, val) { attrs.set(name, String(val)); },
      getAttribute(name) { return attrs.get(name) ?? null; },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      dispatch(type) {
        for (const fn of listeners.get(type) ?? []) fn();
      },
      append(...nodes) {
        for (const n of nodes) {
          this.children.push(typeof n === "string" ? { textContent: n, children: [] } : n);
        }
      },
      replaceChildren(...nodes) {
        for (const child of this.children) {
          if (child.id && byId.get(child.id) === child) byId.delete(child.id);
          for (const grand of child.children ?? []) {
            if (grand.id && byId.get(grand.id) === grand) byId.delete(grand.id);
          }
        }
        this.children = [];
        this.append(...nodes);
      },
      add(opt) { this.options.push(opt); if (!this.value) this.value = opt.value; },
      click() {
        if (this.tagName === "BUTTON" || ["copy", "save", "copy-args", "mode-single", "mode-references", "reset"].includes(this.id)) this.focus();
        this.dispatch("click");
      },
      focus() { this.focused = true; activeElement = this; },
      remove() {},
    };
    if (id) el.id = id;
    return el;
  };

  let activeElement = null;
  let selectedElement = null;

  for (const id of [
    "directory", "builder", "tasks", "picker", "name", "reset",
    "citepulse-modes", "mode-single", "mode-references", "summary",
    "free-route", "fields", "ref-count", "ref-review", "ref-sample-banner",
    "ref-review-list", "ref-scope-note", "field-notice", "hint",
    "sample", "reading", "input-heading", "ticket-sample", "handoff-guide", "json",
    "copy", "copy-label", "save", "save-label", "message",
    "form-route", "form-route-summary", "form-route-steps", "args-json",
    "copy-args", "copy-args-label", "args-message",
    "price", "event", "hosted-instructions", "listing", "cta",
    "store-citepulse", "store-proofgate", "store-edgarpulse", "store-pkgguard", "store-stacklens",
  ]) {
    makeEl("div", id);
  }
  const hint = page.match(/<p id="hint"[^>]*>(.*?)<\/p>/)[1];
  for (const [, attrs] of hint.matchAll(/<span ([^>]*)><\/span>/g)) {
    const child = makeEl("span", attrs.match(/id="([^"]+)"/)[1]);
    for (const [, name, value] of attrs.matchAll(/([\w-]+)="([^"]*)"/g)) child.setAttribute(name, value);
    byId.get("hint").append(child);
  }
  byId.get("input-heading").textContent = "Your Apify input";
  byId.get("copy-label").textContent = "Copy JSON";
  byId.get("save-label").textContent = "Save file";
  byId.get("copy-args-label").textContent = "Copy arguments JSON";
  byId.get("directory").hidden = false;
  byId.get("builder").hidden = true;
  byId.get("hosted-instructions").textContent =
    "Building input here is free and stays in this tab. Hosted runs on Apify are optional and paid — one request uses one listed event. Switch Input to JSON (or use the Form view steps above) and check your plan, total, terms and spending limit before running.";
  for (const name of Object.keys(prices)) {
    byId.get("store-" + name).href = "https://apify.com/m1vj/" + name + "-mcp";
  }

  const windowListeners = new Map();
  let hash = initialHash;
  const location = {
    get hash() { return hash; },
    set hash(v) {
      const next = v.startsWith("#") ? v : "#" + v;
      if (next === hash) return;
      hash = next;
      for (const fn of windowListeners.get("hashchange") ?? []) fn();
    },
  };

  const downloads = [];
  let clipboardImpl = async () => {};
  const document = {
    get activeElement() { return activeElement; },
    body: {
      append(el) {
        if (el.tagName === "A" && el.download) downloads.push({ filename: el.download, href: el.href });
      },
    },
    getElementById: id => byId.get(id) ?? null,
    createElement: tag => makeEl(tag),
    createElementNS: (_, tag) => makeEl(tag),
  };
  const window = {
    addEventListener(type, fn) {
      if (!windowListeners.has(type)) windowListeners.set(type, []);
      windowListeners.get(type).push(fn);
    },
    getSelection: () => ({ selectAllChildren(el) { selectedElement = el; } }),
  };

  runInNewContext(js, {
    document,
    window,
    location,
    Option: function Option(text, value) { return { text, value }; },
    navigator: { clipboard: { writeText: text => clipboardImpl(text) } },
    Blob,
    URL: { createObjectURL: () => "blob:local-test", revokeObjectURL() {} },
    setTimeout: () => 0,
  }, { timeout: 1000 });

  const readText = el => el.textContent + el.children.map(readText).join("");

  return {
    byId,
    location,
    downloads,
    readText,
    getActiveElement: () => activeElement,
    getSelectedElement: () => selectedElement,
    setClipboard(fn) { clipboardImpl = fn; },
    setField(id, value) {
      const el = byId.get(id);
      el.value = value;
      el.dispatch("input");
    },
    blurField(id) {
      byId.get(id).dispatch("blur");
    },
  };
}

test("builder preserves #citepulse default, supports #references direct link, independent drafts, and safe exports", async () => {
  const defaultApp = bootBuilder("");
  expect(defaultApp.byId.get("tasks").children).toHaveLength(5);
  expect(defaultApp.byId.get("picker").options).toHaveLength(5);
  expect(defaultApp.byId.get("citepulse-modes").hidden).toBe(false);
  expect(defaultApp.byId.get("mode-single").getAttribute("aria-pressed")).toBe("true");
  expect(defaultApp.byId.get("mode-references").getAttribute("aria-pressed")).toBe("false");
  expect(defaultApp.byId.get("ref-count").hidden).toBe(true);
  expect(defaultApp.byId.get("price").textContent).toBe("$0.010");
  expect(defaultApp.byId.get("event").textContent).toContain("citation-verify");

  // Edit single citation draft, switch to DOI list, edit DOI list, switch back.
  defaultApp.setField("input-doi", "10.1038/nature12373");
  defaultApp.byId.get("mode-references").click();
  expect(defaultApp.location.hash).toBe("#references");
  expect(defaultApp.byId.get("mode-references").getAttribute("aria-pressed")).toBe("true");
  expect(defaultApp.byId.get("mode-single").getAttribute("aria-pressed")).toBe("false");
  expect(defaultApp.byId.get("ref-count").hidden).toBe(false);
  expect(defaultApp.byId.get("ref-count").textContent).toContain("2 of 25 references ready");
  expect(defaultApp.byId.get("price").textContent).toBe("$0.020");
  expect(defaultApp.byId.get("event").textContent).toContain("reference-list-audit");
  expect(defaultApp.byId.get("hosted-instructions").textContent).toContain("free");
  expect(defaultApp.byId.get("hosted-instructions").textContent).toContain("$0.020 for up to 25 references");
  expect(defaultApp.readText(defaultApp.byId.get("hint"))).toContain("Crossref, OpenAlex and DataCite");

  // Prefilled sample requires a deliberate second click before saving, using a distinct filename.
  defaultApp.byId.get("save").click();
  expect(defaultApp.downloads).toHaveLength(0);
  expect(defaultApp.byId.get("message").textContent).toContain("Built-in example is loaded");
  defaultApp.byId.get("save").click();
  expect(defaultApp.downloads.at(-1)?.filename).toBe("citepulse-references-input.json");
  expect(defaultApp.byId.get("message").textContent).toContain("Saved example as citepulse-references-input.json");

  // Edit DOI list, switch to single citation, confirm both drafts stay independent.
  defaultApp.setField("input-references", "10.1038/nature14539");
  expect(defaultApp.byId.get("ref-count").textContent).toContain("1 of 25 references ready");
  defaultApp.byId.get("mode-single").click();
  expect(defaultApp.location.hash).toBe("#citepulse");
  expect(defaultApp.byId.get("input-doi").value).toBe("10.1038/nature12373");
  defaultApp.byId.get("save").click();
  expect(defaultApp.downloads.at(-1)?.filename).toBe("citepulse-input.json");

  // Resetting DOI list restores only DOI list example, preserving single citation draft.
  defaultApp.byId.get("mode-references").click();
  expect(defaultApp.byId.get("input-references").value).toBe("10.1038/nature14539");
  defaultApp.byId.get("reset").click();
  expect(defaultApp.byId.get("message").textContent).toBe("Example loaded.");
  expect(defaultApp.byId.get("ref-count").textContent).toContain("2 of 25 references ready");
  defaultApp.byId.get("mode-single").click();
  expect(defaultApp.byId.get("input-doi").value).toBe("10.1038/nature12373");

  // Direct #references deep link opens CitePulse DOI list mode with valid JSON preview.
  const direct = bootBuilder("#references");
  expect(direct.byId.get("tasks").children[0].getAttribute("aria-pressed")).toBe("true");
  expect(direct.byId.get("mode-references").getAttribute("aria-pressed")).toBe("true");
  expect(JSON.parse(direct.byId.get("json").textContent)).toEqual({
    tool: "check_reference_list",
    arguments: {
      references: [
        { doi: "10.1038/nature14539", title: "Deep learning" },
        { doi: "10.1038/nature12373" },
      ],
    },
  });

  // Invalid / >25 input disables exports and prevents stale clipboard completion messages.
  let resolveCopy;
  direct.setClipboard(() => new Promise(resolve => { resolveCopy = resolve; }));
  direct.byId.get("copy").click();
  direct.byId.get("copy").click();
  direct.setField("input-references", Array.from({ length: 26 }, (_, i) => `10.1038/nature${10000 + i}`).join("\n"));
  expect(direct.byId.get("copy").disabled).toBe(true);
  expect(direct.byId.get("save").disabled).toBe(true);
  expect(direct.byId.get("input-references").getAttribute("aria-invalid")).toBe("true");
  expect(direct.byId.get("error-references").textContent).toContain("line 26");
  expect(direct.byId.get("ref-count").dataset.state).toBe("error");
  expect(direct.byId.get("json").textContent).toBe("Correct the fields with errors to preview your input.");
  resolveCopy();
  await Promise.resolve();
  expect(direct.byId.get("message").textContent).toBe("");

  // Switching to another Actor hides CitePulse mode toggle, review and reference counter.
  direct.location.hash = "#proofgate";
  expect(direct.byId.get("citepulse-modes").hidden).toBe(true);
  expect(direct.byId.get("ref-count").hidden).toBe(true);
  expect(direct.byId.get("ref-review").hidden).toBe(true);
  expect(direct.byId.get("free-route").hidden).toBe(false);
});

test("parseReferenceList reports normalized duplicates with blank lines, conflicting/missing titles, and exact unchanged items", () => {
  const input = [
    "  DOI: 10.1038/NATURE14539.  \t  Deep learning  ",
    "",
    "https://doi.org/10.1038/nature14539\tRepresentation learning",
    "   ",
    "http://dx.doi.org/10.1038%2Fnature12373;,\t   ",
    "10.1038/nature12373\tGenome sequence",
    "10.1126/science.1234567",
  ].join("\r\n");

  const parsed = parseReferenceList(input);
  expect(parsed.issues).toEqual([]);
  expect(parsed.total).toBe(5);
  expect(parsed.validCount).toBe(5);
  expect(parsed.distinctCount).toBe(3);
  expect(parsed.missingTitleLines).toEqual([5, 7]);
  expect(parsed.duplicates).toEqual([
    {
      doi: "10.1038/nature14539",
      lines: [1, 3],
      titles: ["Deep learning", "Representation learning"],
      hasConflictingTitles: true,
      mixedTitles: false,
    },
    {
      doi: "10.1038/nature12373",
      lines: [5, 6],
      titles: ["Genome sequence"],
      hasConflictingTitles: false,
      mixedTitles: true,
    },
  ]);
  // Output order, duplicates and conflicting titles are never removed, reordered or collapsed.
  expect(parsed.items).toEqual([
    { doi: "10.1038/nature14539", title: "Deep learning" },
    { doi: "10.1038/nature14539", title: "Representation learning" },
    { doi: "10.1038/nature12373" },
    { doi: "10.1038/nature12373", title: "Genome sequence" },
    { doi: "10.1126/science.1234567" },
  ]);

  // Mixed invalid + duplicate lines still report exact valid/distinct counts and source lines without dropping invalid data.
  const mixed = parseReferenceList("10.1038/nature14539\nnot-a-doi\n\nhttps://doi.org/10.1038/NATURE14539");
  expect(mixed.total).toBe(3);
  expect(mixed.validCount).toBe(2);
  expect(mixed.distinctCount).toBe(1);
  expect(mixed.issues).toHaveLength(1);
  expect(mixed.issues[0].line).toBe(2);
  expect(mixed.duplicates[0].lines).toEqual([1, 4]);
  expect(mixed.missingTitleLines).toEqual([1, 4]);
});

test("references review avoids noisy per-keystroke live count, guards sample exports, recovers from invalid input, and clears stale state", async () => {
  // Static accessibility check: #ref-count and #ref-review must not spam live announcements per keystroke.
  expect(page).not.toMatch(/id="ref-count"[^>]*aria-live=/);
  expect(page).not.toMatch(/id="ref-review"[^>]*(?:aria-live=|role="status")/);
  expect(page).toContain('id="field-notice" role="status"');

  const app = bootBuilder("#references");
  const copied = [];
  app.setClipboard(async text => { copied.push(text); });

  // Sample is unmistakable before any handoff.
  expect(app.byId.get("input-heading").textContent).toBe("Example Apify input");
  expect(app.byId.get("ref-sample-banner").hidden).toBe(false);
  expect(app.byId.get("ticket-sample").hidden).toBe(false);
  expect(app.byId.get("copy-label").textContent).toBe("Copy example JSON");
  expect(app.byId.get("save-label").textContent).toBe("Save example file");
  expect(app.byId.get("ref-count").textContent).toContain("2 of 25 references ready (2 distinct)");
  expect(app.readText(app.byId.get("ref-review-list"))).toContain("Optional titles missing: line 2");
  expect(app.byId.get("ref-scope-note").textContent).toContain("Local format check only");
  expect(app.byId.get("ref-scope-note").textContent).toContain("does not verify whether DOIs exist");

  // Accidental sample click does not export, cross-action click does not confirm, deliberate second click succeeds.
  const sampleJson = app.byId.get("json").textContent;
  app.byId.get("save").click();
  expect(app.downloads).toHaveLength(0);
  expect(app.byId.get("message").textContent).toContain("Built-in example is loaded");
  app.byId.get("copy").click();
  expect(copied).toHaveLength(0);
  expect(app.byId.get("message").textContent).toContain("Copy example JSON again");
  app.byId.get("copy").click();
  await Promise.resolve();
  expect(copied).toEqual([sampleJson]);
  expect(app.byId.get("message").textContent).toContain("Copied example JSON");
  app.byId.get("save").click();
  expect(app.downloads).toHaveLength(0);
  app.byId.get("save").click();
  expect(app.downloads).toHaveLength(1);
  expect(app.downloads[0].filename).toBe("citepulse-references-input.json");

  // Duplicates with blank lines, conflicting titles, missing titles, and blur status without per-keystroke chatter.
  const reviewInput = [
    "10.1038/NATURE14539\tDeep learning",
    "",
    "https://doi.org/10.1038/nature14539.\tDifferent title",
    "10.1038/nature12373",
  ].join("\n");
  app.setField("input-references", reviewInput);
  expect(app.byId.get("field-notice").textContent).toBe("");
  expect(app.byId.get("input-heading").textContent).toBe("Your Apify input");
  expect(app.byId.get("ref-sample-banner").hidden).toBe(true);
  expect(app.byId.get("ticket-sample").hidden).toBe(true);
  expect(app.byId.get("copy-label").textContent).toBe("Copy JSON");
  expect(app.byId.get("save-label").textContent).toBe("Save file");
  expect(app.byId.get("ref-count").dataset.state).toBe("warn");
  expect(app.byId.get("ref-count").textContent).toContain("3 of 25 references ready (2 distinct");
  const reviewText = app.readText(app.byId.get("ref-review-list"));
  expect(reviewText).toContain("10.1038/nature14539 (lines 1, 3 · conflicting titles)");
  expect(reviewText).toContain("kept unchanged in order");
  expect(reviewText).toContain("Optional titles missing: line 4");
  expect(JSON.parse(app.byId.get("json").textContent)).toEqual({
    tool: "check_reference_list",
    arguments: {
      references: [
        { doi: "10.1038/nature14539", title: "Deep learning" },
        { doi: "10.1038/nature14539", title: "Different title" },
        { doi: "10.1038/nature12373" },
      ],
    },
  });

  // Non-sample user input exports on a single click.
  app.byId.get("save").click();
  expect(app.downloads).toHaveLength(2);
  app.byId.get("copy").click();
  await Promise.resolve();
  expect(copied).toHaveLength(2);

  // Blur delivers accessible status summary.
  app.blurField("input-references");
  expect(app.byId.get("field-notice").textContent).toContain("3 of 25 references ready (2 distinct");
  expect(app.byId.get("field-notice").textContent).toContain("10.1038/nature14539 (lines 1, 3 · conflicting titles)");
  expect(app.byId.get("field-notice").textContent).toContain("Optional titles missing on line 4");

  // Invalid input blocks export, shows valid vs distinct counts, and recovers cleanly when corrected.
  app.setField("input-references", reviewInput + "\nnot-a-doi");
  expect(app.byId.get("copy").disabled).toBe(true);
  expect(app.byId.get("save").disabled).toBe(true);
  expect(app.byId.get("ref-count").dataset.state).toBe("error");
  expect(app.byId.get("ref-count").textContent).toContain("3 valid of 4 entered (2 distinct)");
  expect(app.byId.get("json").textContent).toBe("Correct the fields with errors to preview your input.");
  app.blurField("input-references");
  expect(app.byId.get("field-notice").textContent).toContain("Line 5:");

  app.setField("input-references", reviewInput);
  expect(app.byId.get("copy").disabled).toBe(false);
  expect(app.byId.get("save").disabled).toBe(false);
  expect(app.byId.get("input-references").getAttribute("aria-invalid")).toBe("false");
  expect(JSON.parse(app.byId.get("json").textContent).arguments.references).toHaveLength(3);

  // Switching tasks clears all references review, sample banner, and status state without leaking.
  app.byId.get("reset").click();
  app.byId.get("save").click(); // arm sample action before switching away
  app.blurField("input-references");
  app.location.hash = "#proofgate";
  expect(app.byId.get("ref-count").hidden).toBe(true);
  expect(app.byId.get("ref-count").textContent).toBe("");
  expect(app.byId.get("ref-count").dataset.state).toBeUndefined();
  expect(app.byId.get("ref-review").hidden).toBe(true);
  expect(app.byId.get("ref-review-list").children).toHaveLength(0);
  expect(app.byId.get("ref-sample-banner").hidden).toBe(true);
  expect(app.byId.get("ticket-sample").hidden).toBe(false);
  expect(app.byId.get("input-heading").textContent).toBe("Example Apify input");
  expect(app.byId.get("copy-label").textContent).toBe("Copy example JSON");
  expect(app.byId.get("save-label").textContent).toBe("Save example file");
  expect(app.byId.get("field-notice").textContent).toBe("");
  expect(app.byId.get("message").textContent).toBe("");
  // ProofGate defaults remain examples after the task switch.
  const beforeProofgateSave = app.downloads.length;
  app.byId.get("save").click();
  expect(app.downloads).toHaveLength(beforeProofgateSave);
  app.byId.get("save").click();
  expect(app.downloads).toHaveLength(beforeProofgateSave + 1);
  expect(app.downloads.at(-1)?.filename).toBe("proofgate-input.json");
});

test("homepage provides prominent ./tools/#references entry with accurate local vs optional Apify help", () => {
  const hero = home.match(/<section class="hero"[\s\S]*?<\/section>/)?.[0] ?? "";
  expect(hero).toContain('href="./tools/#references"');
  expect(hero).toContain("Free DOI review");
  expect(hero).toContain("25 references");
  expect(home).toContain("CitePulse on Apify for $0.02 per batch");
  expect(home).toContain("Partial results can also be billed");
  expect(home).toContain("Confirm the total before running");
  expect(home).not.toMatch(/\b(?:free Apify credit|refund guarantee|SLA)\b/i);
});

const homeBuilders = home.match(/<h3 id="builders-title">[\s\S]*?<\/div>/)?.[0] ?? "";
const homeBuilderLinks = [...homeBuilders.matchAll(/<li><a href="([^"]+)">([^<]+)<\/a><span>([^<]+)<\/span><\/li>/g)]
  .map(([, href, label, scope]) => ({ href, label, scope }));

test("static homepage links cover every request builder once", () => {
  expect(homeBuilderLinks.map(link => link.href)).toEqual([
    "./tools/#citepulse", "./tools/#stacklens", "./tools/#edgarpulse", "./tools/#pkgguard", "./tools/#proofgate",
  ]);
  expect(homeBuilderLinks.map(link => link.href.split("#")[1]).sort()).toEqual(Object.keys(tasks).sort());
  expect(homeBuilders.match(/<li\b/g)).toHaveLength(homeBuilderLinks.length);
  expect(readFileSync(new URL("../site/js/ui.js", import.meta.url), "utf8")).not.toContain("planned-list");
});

for (const name of Object.keys(prices)) {
  test("the homepage " + name + " link opens its own builder with a ready request", () => {
    // Unknown hashes fall back to CitePulse, so check the opened builder as well as the href.
    const link = homeBuilderLinks.find(({ label }) => label === tasks[name].task + " with " + tasks[name].name);
    expect(link).toBeDefined();
    const app = bootBuilder(new URL(link.href, "https://example.test/").hash);
    expect(app.byId.get("name").textContent).toBe(tasks[name].name);
    expect(app.byId.get("listing").href).toBe("https://apify.com/m1vj/" + name + "-mcp");
    expect(JSON.parse(app.byId.get("json").textContent).tool).toBe(tasks[name].tool);
  });
}

test("homepage builder copy separates free preparation, paid runs and agent access", () => {
  expect(homeBuilders).toContain("Prepare a request for free in this tab.");
  expect(homeBuilders).toContain("Paid runs are optional and depend on availability on Apify.");
  expect(homeBuilders).toContain("including platform usage");
  expect(homeBuilders).toContain('href="#free-checks"');
  const boundary = homeBuilders.match(/The agents on this page cannot call ([^.]+)\./)?.[1] ?? "";
  for (const server of PLANNED) expect(boundary).toContain(server.name.replace(" MCP", ""));
  expect(boundary).not.toContain("ProofGate");
});

test("all repeated DOIs and missing title lines remain discoverable within the batch limit", () => {
  const app = bootBuilder("#references");
  const rows = Array.from({length: 25}, (_, i) => "10.1234/item" + (i % 5));
  app.setField("input-references", rows.join("\n"));
  const review = app.readText(app.byId.get("ref-review-list"));
  expect(review).toContain("10.1234/item4 (lines 5, 10, 15, 20, 25)");
  expect(review).toContain("23, 24, 25");
  expect(JSON.parse(app.byId.get("json").textContent).arguments.references.map(r => r.doi)).toEqual(rows);
});

test("every task maps exact Apify Form labels/tools, guides JSON mode, and roundtrips Form arguments", async () => {
  // Verified against sibling *-mcp/apps/apify-actor/.actor/input_schema.json.
  const expectedHandoff = [
    ["citepulse", "CitePulse", "verify_doi_and_citation", "Tool", "Arguments", "verify_doi_and_citation"],
    ["references", "CitePulse", "check_reference_list", "Tool", "Arguments", "verify_doi_and_citation"],
    ["proofgate", "ProofGate", "verify_claim_grounding", "Verification Tool", "Tool Arguments", "verify_claim_grounding"],
    ["edgarpulse", "EdgarPulse", "lookup_company_filings", "Tool", "Tool Arguments", "lookup_company_filings"],
    ["pkgguard", "PkgGuard", "audit_package", "Audit Tool", "Tool Arguments", "audit_package"],
    ["stacklens", "StackLens", "audit_ai_readiness", "Audit Tool", "Tool Arguments", "detect_tech_stack"],
  ];

  expect(page).toContain('<details id="form-route"');
  expect(page).toContain('id="form-route-summary"');
  expect(page).toContain('id="handoff-guide"');
  expect(page).toContain('id="args-json"');
  expect(page).toContain('id="copy-args"');
  expect(page).toContain('id="args-message"');
  expect(page).not.toMatch(/\b(?:localStorage|sessionStorage|indexedDB|document\.cookie|fetch\(|XMLHttpRequest|innerHTML)\b/);

  for (const [hash, actorName, tool, toolField, argsField, defaultTool] of expectedHandoff) {
    const app = bootBuilder("#" + hash);
    const copied = [];
    app.setClipboard(async text => { copied.push(text); });

    const guide = app.byId.get("handoff-guide").textContent;
    expect(guide).toContain("JSON");
    expect(guide).toContain("replace the whole input");
    expect(guide).toContain(argsField);
    expect(guide.toLowerCase()).toContain("do not paste");

    const hosted = app.byId.get("hosted-instructions").textContent;
    expect(hosted.toLowerCase()).toContain("free");
    expect(hosted.toLowerCase()).toContain("optional");
    expect(hosted.toLowerCase()).toContain("paid");
    expect(hosted.toLowerCase()).toContain("terms");

    expect(app.byId.get("form-route").open).toBe(false);
    expect(app.byId.get("form-tool")?.textContent).toBe(tool);
    const stepsText = app.readText(app.byId.get("form-route-steps"));
    expect(stepsText).toContain("replace everything in " + argsField);
    expect(stepsText).toContain(toolField);
    expect(stepsText).toContain(tool);
    expect(stepsText).toContain(argsField);
    if (tool !== defaultTool) {
      expect(stepsText).toContain(defaultTool);
    }

    const fullText = app.byId.get("json").textContent;
    const argsText = app.byId.get("args-json").textContent;
    const fullParsed = JSON.parse(fullText);
    const argsParsed = JSON.parse(argsText);
    expect(argsParsed).not.toHaveProperty("tool");
    expect(argsParsed).not.toHaveProperty("arguments");
    // Reconstructing Apify Form submission from dropdown tool + inner arguments matches full JSON byte-for-byte.
    expect(JSON.stringify({ tool: app.byId.get("form-tool").textContent, arguments: argsParsed }, null, 2)).toBe(fullText);
    expect(fullParsed).toEqual({ tool, arguments: argsParsed });

    // Example exports require a second click on the same action.
    if (true) {
      app.byId.get("copy-args").click();
      expect(copied).toEqual([]);
    }
    app.byId.get("copy-args").click();
    await Promise.resolve();
    expect(copied).toEqual([argsText]);
    const msg = app.byId.get("args-message").textContent;
    expect(msg).toContain(actorName);
    expect(msg).toContain(toolField);
    expect(msg).toContain(tool);
    expect(msg).toContain(argsField);
  }
});

test("a late clipboard result cannot override a save or a newer sample confirmation", async () => {
  for (const [hash, first, next] of [
    ["#citepulse", "copy-args", "save"],
    ["#references", "copy-args", "copy"],
    ["#references", "copy", "copy-args"],
    ["#references", "copy", "save"],
  ]) {
    for (const denied of [false, true]) {
      const app = bootBuilder(hash);
      const el = id => app.byId.get(id);
      let finish;
      app.setClipboard(() => new Promise((resolve, reject) => {
        finish = denied ? () => reject(new Error("Denied")) : resolve;
      }));
      if (hash === "#references" || hash === "#citepulse") el(first).click();
      el(first).click();
      el(next).click();
      const status = () => [el("message").textContent, el("args-message").textContent];
      const expected = status();
      expect(expected.join("")).toMatch(/Saved |again/);
      const focus = app.getActiveElement();
      finish();
      await Promise.resolve();
      expect(status()).toEqual(expected);
      expect(app.getActiveElement()).toBe(focus);
      expect(el("form-route").open).toBe(false);
    }
  }
});

test("form route copy-args respects reference sample guard across action switches, reset, duplicates, invalidation, task switch and clipboard denial", async () => {
  const app = bootBuilder("#references");
  const copied = [];
  app.setClipboard(async text => { copied.push(text); });

  const sampleFull = app.byId.get("json").textContent;
  const sampleArgs = app.byId.get("args-json").textContent;
  expect(JSON.parse(sampleArgs)).toEqual({
    references: [
      { doi: "10.1038/nature14539", title: "Deep learning" },
      { doi: "10.1038/nature12373" },
    ],
  });
  expect(app.byId.get("copy-args-label").textContent).toBe("Copy example arguments");

  // First click on copy-args arms sample guard; cross-action clicks re-arm without exporting.
  app.byId.get("copy-args").click();
  expect(copied).toHaveLength(0);
  expect(app.byId.get("args-message").textContent).toContain("Built-in example is loaded");
  app.byId.get("copy").click();
  expect(copied).toHaveLength(0);
  expect(app.byId.get("args-message").textContent).toBe("");
  expect(app.byId.get("message").textContent).toContain("Copy example JSON again");
  app.byId.get("save").click();
  expect(app.downloads).toHaveLength(0);
  expect(app.byId.get("message").textContent).toContain("Save example file again");
  app.byId.get("copy-args").click();
  expect(copied).toHaveLength(0);
  expect(app.byId.get("message").textContent).toBe("");
  expect(app.byId.get("args-message").textContent).toContain("Copy example arguments again");

  // Reset disarms copy-args so the next click must re-arm rather than copying immediately.
  app.byId.get("reset").click();
  expect(app.byId.get("args-message").textContent).toBe("");
  app.byId.get("copy-args").click();
  expect(copied).toHaveLength(0);
  expect(app.byId.get("args-message").textContent).toContain("Copy example arguments again");

  // Deliberate second click on copy-args copies only sample inner arguments.
  app.byId.get("copy-args").click();
  await Promise.resolve();
  expect(copied).toEqual([sampleArgs]);
  expect(copied[0]).not.toBe(sampleFull);
  expect(app.byId.get("args-message").textContent).toContain("Copied example arguments");
  expect(app.byId.get("args-message").textContent).toContain("check_reference_list");

  // Duplicates in user input preserve order/titles in args-json and reconstruct full JSON exactly.
  const dupInput = [
    "10.1038/NATURE14539\tDeep learning",
    "",
    "https://doi.org/10.1038/nature14539.\tDifferent title",
    "10.1038/nature12373",
  ].join("\n");
  app.setField("input-references", dupInput);
  expect(app.byId.get("copy-args-label").textContent).toBe("Copy arguments JSON");
  expect(app.byId.get("args-message").textContent).toBe("");
  const dupArgs = app.byId.get("args-json").textContent;
  expect(JSON.stringify({ tool: "check_reference_list", arguments: JSON.parse(dupArgs) }, null, 2))
    .toBe(app.byId.get("json").textContent);

  // Single-click copy-args works on user input.
  app.byId.get("copy-args").click();
  await Promise.resolve();
  expect(copied.at(-1)).toBe(dupArgs);
  expect(app.byId.get("args-message").textContent).toContain("Copied arguments only");

  // Clipboard denial focuses and selects #args-json (never #json) with an accessible fallback message.
  app.byId.get("form-route").open = true;
  app.setClipboard(async () => { throw Error("Denied"); });
  app.byId.get("copy-args").click();
  await Promise.resolve();
  await Promise.resolve();
  expect(app.byId.get("args-message").textContent).toContain("Clipboard unavailable");
  expect(app.getActiveElement()).toBe(app.byId.get("args-json"));
  expect(app.getSelectedElement()).toBe(app.byId.get("args-json"));

  // Pending copy-args promise does not leak stale status after invalidation or task switch.
  let resolveArgsCopy;
  app.setClipboard(() => new Promise(resolve => { resolveArgsCopy = resolve; }));
  app.byId.get("copy-args").click();
  app.setField("input-references", dupInput + "\nnot-a-doi");
  expect(app.byId.get("copy-args").disabled).toBe(true);
  expect(app.byId.get("args-json").textContent).not.toContain("nature14539");
  resolveArgsCopy();
  await Promise.resolve();
  expect(app.byId.get("args-message").textContent).toBe("");

  // Switching tasks closes #form-route, clears stale messages, and refreshes Form route to target task.
  app.setField("input-references", dupInput);
  app.byId.get("form-route").open = true;
  let resolveSwitchCopy;
  app.setClipboard(() => new Promise(resolve => { resolveSwitchCopy = resolve; }));
  app.byId.get("copy-args").click();
  app.location.hash = "#stacklens";
  expect(app.byId.get("form-route").open).toBe(false);
  expect(app.byId.get("form-tool").textContent).toBe("audit_ai_readiness");
  expect(app.byId.get("args-json").textContent).not.toContain("nature14539");
  expect(app.byId.get("args-message").textContent).toBe("");
  resolveSwitchCopy();
  await Promise.resolve();
  expect(app.byId.get("args-message").textContent).toBe("");
});

test("ProofGate reports only changed results and keeps focus and validation separate", () => {
  const app = bootBuilder("#proofgate");
  const status = app.byId.get("quote-status");
  expect(status?.getAttribute("role")).toBe("status");
  expect(status.getAttribute("aria-atomic")).toBe("true");
  expect(status.getAttribute("aria-live") ?? "polite").toBe("polite");
  const quote = app.byId.get("input-quote");
  app.setField("input-source", "He said hello.");
  app.setField("input-quote", "hello");
  quote.focus();
  const writes = [];
  let result = status.textContent;
  Object.defineProperty(status, "textContent", {
    get: () => result,
    set(value) { writes.push(value); result = value; },
  });
  const match = "Free local check — Exact match at offset 8 (zero-based UTF-16).";
  const miss = "Free local check — No exact match in this excerpt.";
  const help = "Only paste text into Apify if you can share it.";
  for (const text of ["world", "hello", "world"]) app.setField("input-quote", text);
  app.setField("input-source", "He said hello. Again.");
  expect(writes).toEqual([miss, match, miss]);
  expect(app.readText(app.byId.get("hint"))).toBe(miss + " " + help);
  expect(JSON.parse(app.byId.get("json").textContent).arguments.claims[0].verbatim_quote).toBe("world");
  app.setField("input-quote", "");
  app.setField("input-quote", "");
  expect(app.readText(app.byId.get("hint"))).toBe(help);
  expect(app.getActiveElement()).toBe(quote);
  expect(quote.getAttribute("aria-invalid")).toBe("true");
  app.blurField("input-quote");
  expect(app.byId.get("field-notice").textContent).toContain("Exact quote");
  app.setField("input-quote", "hello");
  app.location.hash = "#references";
  app.location.hash = "#proofgate";
  expect(app.byId.get("quote-status")).toBe(status);
  expect(writes).toEqual([miss, match, miss, "", match, "", match]);
});

test("resolver suffixes survive DOI list review, mode changes and export", () => {
  const link = "https://doi.org/10.99999/";
  const input = ["demo", "demo%2E,", "demo%3B.", "demo%2C", "DEMO"]
    .map((suffix, i) => link + suffix + "\tTitle " + i).join("\n");
  const references = ["demo", "demo.", "demo;", "demo,", "demo"]
    .map((suffix, i) => ({ doi: "10.99999/" + suffix, title: "Title " + i }));
  const parsed = parseReferenceList(input);
  expect(parsed.duplicates.map(({ doi, lines }) => ({ doi, lines }))).toEqual([
    { doi: "10.99999/demo", lines: [1, 5] },
  ]);
  const app = bootBuilder("#references");
  app.setField("input-references", input);
  app.byId.get("mode-single").click();
  app.setField("input-title", "");
  app.setField("input-doi", link + "demo%3B");
  expect(JSON.parse(app.byId.get("json").textContent)).toEqual({
    tool: "verify_doi_and_citation", arguments: { doi: "10.99999/demo;" },
  });
  app.byId.get("mode-references").click();
  expect(app.byId.get("ref-count").textContent).toContain("4 distinct · 1 repeated row");
  const request = { tool: "check_reference_list", arguments: { references } };
  expect(JSON.parse(app.byId.get("json").textContent)).toEqual(request);
  let copied;
  app.setClipboard(async text => { copied = text; });
  app.byId.get("copy").click();
  expect(JSON.parse(copied)).toEqual(request);
});

test("DOI links decode once and retain both dot-segment checks", () => {
  const link = "http://dx.doi.org/10.99999/";
  for (const [suffix, expected] of [
    ["demo%2E", "demo."], ["demo%3B", "demo;"], ["demo%252E", "demo%2e"],
    ["demo%2Fpart;,", "demo/part"], ["demo.,;", "demo"],
  ]) {
    expect(build("citepulse", { doi: link + suffix }).doi).toBe("10.99999/" + expected);
  }
  for (const suffix of ["demo%2", "demo%00", "demo?x", "demo#x", "demo/..", "demo%2F%2E.", "demo/%2E,", "%2E%2E/part"]) {
    expect(() => build("citepulse", { doi: link + suffix })).toThrow("doi");
    expect(parseReferenceList(link + suffix).issues).toHaveLength(1);
  }
});

for (const [name, field, edit, args] of [
  ["edgarpulse", "count", "5", { ticker_or_cik: "AAPL", form_types: ["10-K"], limit: 5 }],
  ["pkgguard", "version", "1.2.3", { ecosystem: "npm", name: "zod", version: "1.2.3", include_scorecard: false }],
  ["stacklens", "html", "<h1>Draft</h1>", { fixture: { url: "https://example.invalid/draft", html: "<h1>Draft</h1>" } }],
]) {
  test(name + " distinguishes example exports from a single edited field", () => {
    const app = bootBuilder("#" + name);
    const get = id => app.byId.get(id);
    const copied = [];
    app.setClipboard(async text => { copied.push(JSON.parse(text)); });
    const example = JSON.parse(get("json").textContent);
    expect(get("input-heading").textContent).toBe("Example Apify input");
    expect(get("ticket-sample").hidden).toBe(false);
    expect(get("ticket-sample").textContent).not.toMatch(/DOI|CitePulse/);
    for (const action of ["copy", "save", "copy-args"]) {
      get(action).click();
      const notice = get(action === "copy-args" ? "args-message" : "message").textContent;
      expect(notice).toContain("again");
      expect(notice).not.toMatch(/DOI|CitePulse/);
    }
    expect(copied).toEqual([]);
    expect(app.downloads).toHaveLength(0);
    get("copy-args").click();
    expect(copied).toEqual([example.arguments]);
    app.setField("input-" + field, edit);
    expect(get("ticket-sample").hidden).toBe(true);
    expect(get("input-heading").textContent).toBe("Your Apify input");
    get("copy").click();
    expect(copied[1]).toEqual({ tool: tasks[name].tool, arguments: args });
    app.location.hash = "#references";
    expect(get("ticket-sample").textContent).toContain("your own list");
    app.location.hash = "#" + name;
    expect(get("input-heading").textContent).toBe("Your Apify input");
    app.setField("input-" + field, "");
    for (const action of ["copy", "save", "copy-args"]) expect(get(action).disabled).toBe(true);
    get("reset").click();
    expect(get("input-heading").textContent).toBe("Example Apify input");
    expect(JSON.parse(get("json").textContent)).toEqual(example);
    get("save").click();
    get("reset").click();
    get("save").click();
    expect(app.downloads).toHaveLength(0);
    get("save").click();
    expect(app.downloads[0].filename).toBe(name + "-input.json");
  });
}


test("single DOI and ProofGate defaults are examples, while semantic edits remain guarded", () => {
  for (const hash of ["citepulse", "proofgate"]) {
    const app = bootBuilder("#" + hash);
    const heading = app.byId.get("input-heading");
    expect(heading.textContent).toBe("Example Apify input");
    expect(app.byId.get("ticket-sample").hidden).toBe(false);
    const before = app.downloads.length;
    app.byId.get("save").click();
    expect(app.downloads).toHaveLength(before);
    app.byId.get("save").click();
    expect(app.downloads).toHaveLength(before + 1);
    if (hash === "citepulse") {
      app.setField("input-doi", "  " + tasks.citepulse.fields[0].example + "  ");
    } else {
      app.setField("input-quote", tasks.proofgate.fields[1].example + " ");
      expect(app.byId.get("input-heading").textContent).toBe("Your Apify input");
      expect(JSON.parse(app.byId.get("json").textContent).arguments.claims[0].verbatim_quote.endsWith(" ")).toBe(true);
    }
    if (hash === "citepulse") expect(app.byId.get("input-heading").textContent).toBe("Example Apify input");
    app.setField(hash === "citepulse" ? "input-title" : "input-quote", "edited");
    expect(app.byId.get("input-heading").textContent).toBe("Your Apify input");
    expect(app.byId.get("ticket-sample").hidden).toBe(true);
  }
});


test("full JSON and arguments clipboard writes serialize in call order", async () => {
  const app = bootBuilder("#citepulse");
  app.setField("input-title", "Edited title");
  const full = app.byId.get("json").textContent;
  const args = app.byId.get("args-json").textContent;
  const starts = [];
  const finish = [];
  app.setClipboard(text => new Promise(resolve => {
    starts.push(text);
    finish.push(resolve);
  }));
  app.byId.get("copy").click();
  app.byId.get("copy-args").click();
  await Promise.resolve();
  expect(starts).toEqual([full]);
  finish[0]();
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(starts).toEqual([full, args]);
  finish[1]();
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(app.byId.get("args-message").textContent).toContain("Copied arguments only");
  expect(app.byId.get("message").textContent).toBe("");
});

test("invalidated queued clipboard bytes never dispatch after edit and save", async () => {
  const app = bootBuilder("#citepulse");
  app.setField("input-title", "Draft title");
  const full = app.byId.get("json").textContent;
  const args = app.byId.get("args-json").textContent;
  const starts = [];
  let finish;
  app.setClipboard(text => new Promise(resolve => {
    starts.push(text);
    finish = resolve;
  }));
  app.byId.get("copy").click();
  app.byId.get("copy-args").click();
  app.setField("input-title", "Edited after copy");
  app.byId.get("save").click();
  finish();
  await Promise.resolve();
  await Promise.resolve();
  expect(starts).toEqual([full]);
  expect(starts).not.toContain(args);
});

test("clipboard denial after dismissal does not reopen Form or steal focus", async () => {
  const app = bootBuilder("#citepulse");
  app.setField("input-title", "Draft title");
  let deny;
  app.setClipboard(() => new Promise((resolve, reject) => { deny = reject; }));
  app.byId.get("copy-args").click();
  app.byId.get("form-route").open = false;
  app.byId.get("json").focus();
  deny(new Error("Denied"));
  await Promise.resolve();
  await Promise.resolve();
  expect(app.byId.get("form-route").open).toBe(false);
  expect(app.getActiveElement()).toBe(app.byId.get("json"));
  expect(app.byId.get("args-message").textContent).toContain("Clipboard unavailable");
});
