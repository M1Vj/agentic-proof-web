import { checkVerifier, decide, evidence, ground, preflight, tamper } from "./quote-repair.js";

const span = ({ start, end }) => `[${start}, ${end})`;

export async function mountEditor(page, reference) {
  const get = id => page.getElementById("editor-" + id);
  const write = (id, value) => { get(id).textContent = value; };
  let run = await preflight(reference);
  const [a, b] = run.before.metadata.claims;
  const { mismatch, remediation } = run.before.findings[0];
  let busy = false;
  let edited = false;

  function bind(id, action) {
    get(id).addEventListener("click", async () => {
      if (busy) return;
      busy = true;
      write("error", "");
      try {
        await action();
      } catch {
        write("error", "This action could not finish. No new result was verified. Start a new review or reload the page.");
      } finally {
        busy = false;
      }
    });
  }

  function renderReceipt(side, receipt) {
    write(side + "-status", receipt.status);
    get(side + "-status").dataset.status = receipt.status;
    write(side + "-summary", receipt.summary);
    write(side + "-text", receipt.metadata.claims[1].text);
    write(side + "-hash", receipt.receipt_sha256);
  }

  function renderReview() {
    const { before, after, consent } = run;
    renderReceipt("before", before);
    get("choice").hidden = consent !== null;
    get("finish").hidden = consent === null;
    get("after-status").hidden = get("after-details").hidden = get("tests").hidden = !after;
    if (after) {
      renderReceipt("after", after);
      write("decision", "Approved. Quote B now matches the source. Both quotes pass.");
    } else {
      const denied = consent === "denied";
      write("decision", denied ? "Denied. The draft still fails. Nothing changed or left this tab." : "");
      write("after-summary", denied ? "No receipt issued. You denied the correction." : "Waiting for your decision.");
    }
    edited = false;
    write("edit", "Edit 1 Word Back");
    write("probe", "");
  }

  for (const [id, consent] of [["deny", "denied"], ["approve", "approved"]]) {
    bind(id, async () => {
      run = await decide(run, consent);
      renderReview();
      get("decision").focus();
    });
  }
  bind("restart", async () => {
    run = await preflight(reference);
    renderReview();
    get("deny").focus();
  });
  bind("tamper", async () => {
    const result = await tamper(run.after);
    if (!result.computed || result.hashMatches) throw new Error("Tamper test inconclusive");
    write("probe", `Integrity FAIL. Changing “Median” to “median” changed one byte. Recomputed SHA-256: ${result.computed}`);
  });
  bind("edit", async () => {
    const [first, fixed] = run.after.metadata.claims;
    const second = edited ? fixed : b;
    const result = await checkVerifier(() => ground(run.source, [first, second]));
    if (!result.receipt) throw new Error("Grounding unavailable");
    edited = !edited;
    write("edit", edited ? "Restore 1 Word" : "Edit 1 Word Back");
    write("probe", `Grounding ${result.status.toUpperCase()}. “${second.text}” ${result.receipt.summary}`);
  });
  bind("outage", async () => {
    const result = await checkVerifier(() => Promise.reject(new Error("Simulated outage")));
    write("probe", `Verifier status: ${result.status}. No reply, no new receipt. The previous result cannot verify this attempt.`);
  });
  bind("download", async () => {
    const bundle = await evidence(run);
    const blob = new Blob([JSON.stringify(bundle, null, 2) + "\n"], { type: "application/json" });
    const link = page.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = `repair-this-quote-${run.consent}.json`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  });

  write("source", run.source);
  write("a", a.text);
  write("b", b.text);
  write("span-a", span(a));
  write("span-b", span(b));
  write("mismatch", span(mismatch));
  write("old", mismatch.quote);
  write("new", mismatch.expected);
  write("proposed", remediation);
  write("integrity", run.before.metadata.integrity);
  renderReview();
  write("load", "");
  get("review").hidden = false;
}

if (typeof document !== "undefined") {
  try {
    const response = await fetch(new URL("../fixtures/repair-this-quote-bundle.json", import.meta.url), {
      mode: "same-origin", credentials: "omit", redirect: "error",
    });
    if (!response.ok) throw new Error("Fixture unavailable");
    await mountEditor(document, await response.json());
  } catch {
    document.getElementById("editor-load").textContent =
      "Preflight unavailable. Reload over HTTPS or download the example and verifier below.";
  }
}
