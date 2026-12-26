import { FREE_LIMITS, SAMPLE_IDS } from "./capabilities.js";

const TXT_RECORDS = (description) => ({
  type: "array",
  maxItems: 8,
  description,
  items: { type: "string", minLength: 1, maxLength: 2000 },
});

/**
 * The names, descriptions and input schemas of the verification actions. The page's
 * actions (site-actions.js) and the ones shared with other agent sites
 * (bridge/bridge-actions.js) use the same shapes, so one set of instructions fits both.
 */
export class ActionShapes {
  static SAMPLE_IDS = [...SAMPLE_IDS];

  static STATE_DESCRIPTION = "Read what this site can verify: which checks run live and free, which are paid and only shown as recorded samples, which verification servers are not connected yet, the free limits, the sample receipts, where paid checks run and the partner site's link. Changes nothing. Call it before answering what the site can or cannot check.";

  static CLAIM_DESCRIPTION = `Call it only when the visitor asks to check quotes or claims against text they supplied. Checks that each verbatim_quote appears word for word in the named source. It does not judge meaning, paraphrase or whether the source is true. Up to ${FREE_LIMITS.maxClaims} claims and ${FREE_LIMITS.maxSourceChars} source characters per call. Returns ok true with the receipt's status, findings, not_tested list and hash_verified, or ok false with a reason.`;

  static EMAIL_DESCRIPTION = `Call it only when the visitor asks to check email authentication and has given DNS TXT records. Checks SPF, DMARC and DKIM from those pasted records. It makes no live DNS lookup: ask the visitor for the records, never guess them. Up to ${FREE_LIMITS.maxDkimSelectors} DKIM selectors. Returns ok true with the receipt's status, findings, not_tested list and hash_verified, or ok false with a reason.`;

  static state() {
    return {
      name: "get_workbench_state",
      effect: "read",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
    };
  }

  /**
   * :param withBaseline: True on the page, where an earlier receipt can be the baseline.
   */
  static claimGrounding(withBaseline) {
    const properties = {
      sources: {
        type: "array",
        minItems: 1,
        maxItems: 10,
        description: "The source texts, exactly as the visitor gave them.",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["id", "text"],
          properties: {
            id: { type: "string", minLength: 1, maxLength: 64, description: "A short name for this source, such as changelog." },
            text: { type: "string", minLength: 1, maxLength: FREE_LIMITS.maxSourceChars, description: "The full source text." },
          },
        },
      },
      claims: {
        type: "array",
        minItems: 1,
        maxItems: FREE_LIMITS.maxClaims,
        description: "The quotes to look for.",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["source_id", "verbatim_quote"],
          properties: {
            claim_id: { type: "string", minLength: 1, maxLength: 64, description: "Optional short name for the claim." },
            source_id: { type: "string", minLength: 1, maxLength: 64, description: "The id of the source this quote should come from." },
            verbatim_quote: { type: "string", minLength: 1, maxLength: 4000, description: "The exact words to find in the source." },
            expected_offset: { type: "integer", minimum: 0, maximum: FREE_LIMITS.maxSourceChars, description: "Optional character position where the quote should start." },
          },
        },
      },
      normalize_whitespace: { type: "boolean", description: "True to ignore differences in spaces and line breaks." },
    };
    if (withBaseline) {
      properties.baseline_receipt_id = {
        type: "string",
        minLength: 4,
        maxLength: 128,
        description: "Optional. A page-minted selection_ref for an earlier claim-grounding receipt. The result then says which findings are new, still open or resolved.",
      };
    }
    return {
      name: "verify_claim_grounding",
      inputSchema: { type: "object", additionalProperties: false, required: ["sources", "claims"], properties },
    };
  }

  static emailAuth(withBaseline) {
    const properties = {
      domain: { type: "string", minLength: 4, maxLength: 253, description: "The sending domain, such as example.com." },
      spf: TXT_RECORDS("The TXT records at the domain that start with v=spf1."),
      dmarc: TXT_RECORDS("The TXT records at _dmarc.<domain>."),
      dkim: {
        type: "array",
        maxItems: FREE_LIMITS.maxDkimSelectors,
        description: "DKIM selectors with the TXT records at <selector>._domainkey.<domain>.",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["selector", "records"],
          properties: {
            selector: { type: "string", minLength: 1, maxLength: 63, description: "The DKIM selector, such as s1." },
            records: TXT_RECORDS("The TXT records for this selector."),
          },
        },
      },
      spf_includes: {
        type: "array",
        maxItems: 10,
        description: "Optional. The SPF records of each domain the SPF record includes.",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["domain", "records"],
          properties: {
            domain: { type: "string", minLength: 4, maxLength: 253, description: "The included domain." },
            records: TXT_RECORDS("That domain's SPF TXT records."),
          },
        },
      },
    };
    if (withBaseline) {
      properties.baseline_receipt_id = {
        type: "string",
        minLength: 4,
        maxLength: 128,
        description: "Optional. A page-minted selection_ref for an earlier email-authentication receipt, to compare with.",
      };
    }
    return {
      name: "verify_email_auth",
      inputSchema: { type: "object", additionalProperties: false, required: ["domain"], properties },
    };
  }
}
