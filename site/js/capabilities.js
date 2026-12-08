export const PROOFGATE = Object.freeze({
  id: "proofgate",
  name: "ProofGate MCP",
  url: "https://proofgate-mcp.bjmabansag22.workers.dev/mcp",
  origin: "https://proofgate-mcp.bjmabansag22.workers.dev",
  receiptSchema: "proofgate_receipt_v1",
});

export const LINKS = Object.freeze({
  glama: "https://glama.ai/mcp/servers/M1Vj/proofgate-mcp",
  apify: "https://apify.com/m1vj/proofgate-mcp",
  registry: "https://registry.modelcontextprotocol.io/v0/servers?search=io.github.M1Vj/proofgate-mcp",
  github: "https://github.com/M1Vj/proofgate-mcp",
});

export const PARTNERS = Object.freeze([
  {
    name: "Agent Atlas",
    link: "https://agent-atlas-phi.vercel.app/",
    network: "https://agent-atlas-phi.vercel.app/agent_atlas",
    askFor: "Finding open agentic websites and checking a site's spec conformance before linking to it.",
  },
]);

export const FREE_LIMITS = Object.freeze({
  maxClaims: 5,
  maxSourceChars: 20000,
  maxDkimSelectors: 2,
});

export const CHECKS = Object.freeze([
  {
    tool: "verify_claim_grounding",
    title: "Claim grounding",
    auditor: "claim_and_citation_auditor",
    mode: "live",
    blurb: "Checks that each quoted claim appears word for word in the source text you supply.",
    limit: `Free on the hosted endpoint up to ${FREE_LIMITS.maxClaims} claims and ${FREE_LIMITS.maxSourceChars.toLocaleString("en-US")} source characters per call.`,
  },
  {
    tool: "verify_email_auth",
    title: "Email authentication",
    auditor: "web_and_email_release_auditor",
    mode: "live",
    blurb: "Checks SPF, DMARC and DKIM from DNS TXT records you paste in.",
    limit: `Free on the hosted endpoint for pasted records with up to ${FREE_LIMITS.maxDkimSelectors} DKIM selectors. A live DNS lookup is a paid check.`,
  },
  {
    tool: "verify_web_release",
    title: "Web release preflight",
    auditor: "web_and_email_release_auditor",
    mode: "sample",
    price: "$0.010 per call",
    blurb: "Checks status code, noindex, canonical tag, security headers, robots.txt and llms.txt.",
    limit: "Paid on the hosted endpoint. This page shows a recorded sample receipt.",
  },
  {
    tool: "verify_hreflang_live",
    title: "Hreflang cluster",
    auditor: "web_and_email_release_auditor",
    mode: "sample",
    price: "$0.020 per call",
    blurb: "Checks language tags, self-references and return links across up to 25 pages.",
    limit: "Paid on the hosted endpoint. This page shows a recorded sample receipt.",
  },
  {
    tool: "verify_merchant_feed",
    title: "Merchant feed",
    auditor: "web_and_email_release_auditor",
    mode: "sample",
    price: "$0.020 per call",
    blurb: "Checks a Google Merchant TSV feed for required columns, duplicate IDs, prices and links.",
    limit: "Paid on the hosted endpoint. This page shows a recorded sample receipt.",
  },
]);

export const PLANNED = Object.freeze([
  {
    id: "citepulse",
    name: "CitePulse MCP",
    auditor: "claim_and_citation_auditor",
    job: "Academic citation checks: does a cited paper exist, and do its details match.",
  },
  {
    id: "stacklens",
    name: "StackLens MCP",
    auditor: "web_and_email_release_auditor",
    job: "Tech-stack detection, AI-readiness and security-header audits of a live site.",
  },
  {
    id: "pkgguard",
    name: "PkgGuard MCP",
    auditor: "supply_chain_and_filing_auditor",
    job: "Package vulnerability, license and typosquatting audits.",
  },
  {
    id: "edgarpulse",
    name: "EdgarPulse MCP",
    auditor: "supply_chain_and_filing_auditor",
    job: "SEC EDGAR filings, XBRL financials and legal-entity identifier checks.",
  },
]);

const CHANGELOG = "Northwind API 2.4 ships on 14 January. Median response time fell from 61 ms to 42 ms in the public benchmark. Rate limits stay at 600 requests per minute. The legacy v1 endpoints are removed in this release.";

export const EXAMPLES = Object.freeze({
  "claims-draft": {
    title: "Release notes, first draft",
    note: "Three quotes from a changelog. One of them is not in the source.",
    tool: "verify_claim_grounding",
    arguments: {
      sources: [{ id: "changelog", text: CHANGELOG }],
      claims: [
        { claim_id: "claim-1", source_id: "changelog", verbatim_quote: "Median response time fell from 61 ms to 42 ms" },
        { claim_id: "claim-2", source_id: "changelog", verbatim_quote: "Rate limits stay at 600 requests per minute" },
        { claim_id: "claim-3", source_id: "changelog", verbatim_quote: "uptime of 99.99% over the last quarter" },
      ],
      timestamp_utc: "2026-12-08T00:00:00.000Z",
    },
  },
  "claims-fixed": {
    title: "Release notes, corrected",
    note: "The unsupported quote is replaced. Compared with the first draft, the finding shows as resolved.",
    tool: "verify_claim_grounding",
    baseline: "claims-draft",
    arguments: {
      sources: [{ id: "changelog", text: CHANGELOG }],
      claims: [
        { claim_id: "claim-1", source_id: "changelog", verbatim_quote: "Median response time fell from 61 ms to 42 ms" },
        { claim_id: "claim-2", source_id: "changelog", verbatim_quote: "Rate limits stay at 600 requests per minute" },
        { claim_id: "claim-3", source_id: "changelog", verbatim_quote: "The legacy v1 endpoints are removed in this release" },
      ],
      baseline_finding_ids: ["FABRICATED_QUOTE:claim-3"],
      timestamp_utc: "2026-12-08T00:05:00.000Z",
    },
  },
  "email-snapshot": {
    title: "Sending domain before launch",
    note: "Pasted TXT records for a domain whose DMARC policy is still set to none.",
    tool: "verify_email_auth",
    arguments: {
      domain: "northwind.example",
      dkim_selectors: ["s1"],
      snapshot: {
        spf: ["v=spf1 include:_spf.mailhost.example ~all"],
        dmarc: ["v=DMARC1; p=none; rua=mailto:dmarc@northwind.example"],
        dkim: { s1: ["v=DKIM1; k=rsa; p=MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQC7"] },
        spf_includes: { "_spf.mailhost.example": ["v=spf1 ip4:192.0.2.0/24 -all"] },
      },
      timestamp_utc: "2026-12-08T00:10:00.000Z",
    },
  },
});

export const SAMPLES = Object.freeze([
  { id: "claims-draft", tool: "verify_claim_grounding", title: "Claim grounding: one unsupported quote", source: "hosted endpoint" },
  { id: "claims-fixed", tool: "verify_claim_grounding", title: "Claim grounding: corrected, with baseline diff", source: "hosted endpoint" },
  { id: "email-snapshot", tool: "verify_email_auth", title: "Email authentication: DMARC not enforced", source: "hosted endpoint" },
  { id: "web-release", tool: "verify_web_release", title: "Web release: noindex left on a launch page", source: "open-source CLI" },
  { id: "hreflang", tool: "verify_hreflang_live", title: "Hreflang: missing return link", source: "open-source CLI" },
  { id: "merchant-feed", tool: "verify_merchant_feed", title: "Merchant feed: duplicate ID and bad price", source: "open-source CLI" },
]);

export const SAMPLE_IDS = Object.freeze(SAMPLES.map((sample) => sample.id));
