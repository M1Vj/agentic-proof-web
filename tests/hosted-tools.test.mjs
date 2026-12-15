import { expect, test } from "bun:test";
import { runInNewContext } from "node:vm";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

const page = readFileSync(new URL("../site/tools/index.html", import.meta.url), "utf8");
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
const tasks = runInNewContext("const tasks = " + source + "\ntasks", {}, { timeout: 1000 });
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
  expect(page).toContain('href="../#workbench"');
  expect(page).toContain("Exact matching is free here");
  expect(page).toContain("$('free-route').hidden = current !== 'proofgate'");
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
          if (typeof n !== "string") this.children.push(n);
        }
      },
      replaceChildren(...nodes) {
        for (const child of this.children) {
          if (child.id) byId.delete(child.id);
          for (const grand of child.children ?? []) {
            if (grand.id) byId.delete(grand.id);
          }
        }
        this.children = [];
        this.append(...nodes);
      },
      add(opt) { this.options.push(opt); },
      click() { this.dispatch("click"); },
      focus() { this.focused = true; },
      remove() {},
    };
    if (id) el.id = id;
    return el;
  };

  for (const id of [
    "directory", "builder", "tasks", "picker", "name", "reset",
    "citepulse-modes", "mode-single", "mode-references", "summary",
    "free-route", "fields", "ref-count", "field-notice", "hint",
    "sample", "reading", "json", "copy", "save", "message",
    "price", "event", "hosted-instructions", "listing", "cta",
    "store-citepulse", "store-proofgate", "store-edgarpulse", "store-pkgguard", "store-stacklens",
  ]) {
    makeEl("div", id);
  }
  byId.get("directory").hidden = false;
  byId.get("builder").hidden = true;
  byId.get("hosted-instructions").textContent =
    "One request uses one listed event. Paste the JSON into Apify and check your plan, total and spending limit before running.";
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
    getSelection: () => ({ selectAllChildren() {} }),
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

  return {
    byId,
    location,
    downloads,
    setClipboard(fn) { clipboardImpl = fn; },
    setField(id, value) {
      const el = byId.get(id);
      el.value = value;
      el.dispatch("input");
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
  expect(defaultApp.byId.get("hint").textContent).toContain("Crossref, OpenAlex and DataCite");

  // Save uses distinct filename for DOI list vs single citation.
  defaultApp.byId.get("save").click();
  expect(defaultApp.downloads.at(-1)?.filename).toBe("citepulse-references-input.json");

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

  // Switching to another Actor hides CitePulse mode toggle and reference counter.
  direct.location.hash = "#proofgate";
  expect(direct.byId.get("citepulse-modes").hidden).toBe(true);
  expect(direct.byId.get("ref-count").hidden).toBe(true);
  expect(direct.byId.get("free-route").hidden).toBe(false);
});
