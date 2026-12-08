const HEX_64 = /^[a-f0-9]{64}$/;
const STATUSES = new Set(["pass", "fail", "partial"]);
const SEVERITIES = new Set(["error", "warning", "info"]);

export const RECEIPT_SCHEMA = "proofgate_receipt_v1";

function serialize(value) {
  if (value === null) return "null";
  if (typeof value === "object" && typeof value.toJSON === "function") return serialize(value.toJSON());
  switch (typeof value) {
    case "boolean":
      return value ? "true" : "false";
    case "number":
      return Number.isFinite(value) ? JSON.stringify(value) : "null";
    case "string":
      return JSON.stringify(value);
    case "object": {
      if (Array.isArray(value)) {
        return `[${value.map((item) => serialize(item) ?? "null").join(",")}]`;
      }
      const parts = [];
      for (const key of Object.keys(value).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))) {
        const serialized = serialize(value[key]);
        if (serialized !== undefined) parts.push(`${JSON.stringify(key)}:${serialized}`);
      }
      return `{${parts.join(",")}}`;
    }
    case "bigint":
      throw new TypeError("A receipt cannot hold a BigInt.");
    default:
      return undefined;
  }
}

export function canonicalizeJson(value) {
  return serialize(value) ?? "null";
}

export async function sha256Hex(text) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function receiptShapeProblems(receipt) {
  const problems = [];
  if (!receipt || typeof receipt !== "object" || Array.isArray(receipt)) return ["The receipt is not a JSON object."];
  if (receipt.schema_version !== RECEIPT_SCHEMA) problems.push(`schema_version is not "${RECEIPT_SCHEMA}".`);
  if (typeof receipt.tool !== "string" || !receipt.tool) problems.push("tool is missing.");
  if (typeof receipt.timestamp_utc !== "string" || Number.isNaN(Date.parse(receipt.timestamp_utc))) problems.push("timestamp_utc is not a date.");
  if (!HEX_64.test(receipt.target_hash || "")) problems.push("target_hash is not a SHA-256 hex digest.");
  if (!STATUSES.has(receipt.status)) problems.push("status is not pass, fail or partial.");
  if (typeof receipt.summary !== "string") problems.push("summary is missing.");
  if (!HEX_64.test(receipt.receipt_sha256 || "")) problems.push("receipt_sha256 is not a SHA-256 hex digest.");
  if (!Array.isArray(receipt.findings)) {
    problems.push("findings is not a list.");
  } else {
    receipt.findings.forEach((finding, index) => {
      if (!finding || typeof finding.id !== "string" || !SEVERITIES.has(finding.severity)) {
        problems.push(`findings[${index}] needs an id and a severity of error, warning or info.`);
      }
    });
  }
  if (!Array.isArray(receipt.not_tested)) {
    problems.push("not_tested is not a list.");
  } else {
    receipt.not_tested.forEach((entry, index) => {
      if (!entry || typeof entry !== "object" || Array.isArray(entry) || typeof entry.item !== "string" || typeof entry.reason !== "string") {
        problems.push(`not_tested[${index}] needs string item and reason fields.`);
      }
    });
  }
  const diff = receipt.diff_vs_baseline;
  if (diff !== null) {
    const lists = diff && typeof diff === "object" ? [diff.new, diff.open, diff.resolved] : [];
    if (lists.length !== 3 || !lists.every(Array.isArray)) problems.push("diff_vs_baseline is neither null nor {new, open, resolved}.");
  }
  return problems;
}

export async function verifyReceipt(receipt) {
  const problems = receiptShapeProblems(receipt);
  if (problems.length) return { valid: false, hashMatches: false, computed: "", claimed: "", problems };
  const { receipt_sha256: claimed, ...unsigned } = receipt;
  const canonical = canonicalizeJson(unsigned);
  const computed = await sha256Hex(canonical);
  const hashMatches = computed === claimed;
  return {
    valid: hashMatches,
    hashMatches,
    computed,
    claimed,
    canonicalBytes: new TextEncoder().encode(canonical).length,
    problems: hashMatches ? [] : ["The receipt's content does not match its receipt_sha256."],
  };
}

export function parseReceiptText(text) {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { receipt: null, problem: "That is not valid JSON." };
  }
  const receipt = parsed?.structuredContent ?? parsed?.result?.structuredContent ?? parsed?.receipt ?? parsed;
  return { receipt, problem: "" };
}

export function summarizeReceipt(receipt) {
  const counts = { error: 0, warning: 0, info: 0 };
  for (const finding of receipt.findings) counts[finding.severity] += 1;
  return {
    tool: receipt.tool,
    status: receipt.status,
    summary: receipt.summary,
    receipt_sha256: receipt.receipt_sha256,
    target_hash: receipt.target_hash,
    timestamp_utc: receipt.timestamp_utc,
    finding_counts: counts,
    findings: receipt.findings.map(({ id, severity, locator, message, remediation }) => ({ id, severity, locator, message, remediation })),
    diff_vs_baseline: receipt.diff_vs_baseline,
    not_tested: receipt.not_tested,
  };
}
