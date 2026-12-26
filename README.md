# VeriWeb

[**Repair This Quote**](https://m1vj.github.io/agentic-proof-web/#repair-this-quote) in 60 seconds.
The draft says “Average” where a synthetic lab report says “Median”. The journal editor
checks two quotes in your browser and shows the exact source spans. No key or account required.

## Reproduce the repair

1. Review the failed preflight. Quote A matches. In B, the changed word covers source
   characters `[100, 106)` (zero-based, end excluded).
2. **Deny Correction** keeps the failed receipt and records the decision. Download it or
   start a new review. **Approve Correction** replaces just B with its source passage,
   runs both checks again and issues a passing receipt.
3. Change one byte to break the receipt hash, change one word to break grounding, then
   restore it. Simulate an outage to see `unknown`. A missing result issues no receipt.

The handoff is a deterministic replay. The editor never calls an LLM, MCP server or paid
service. It reads a [frozen reference run](site/fixtures/repair-this-quote-bundle.json)
from this site and computes your own receipts locally. The reference decision never
authorizes a change. Downloads include the excerpt, agent names, decision, receipts and
hashes. The test controls operate on copies.

From the checkout, use Node 22 or later with no packages or network access.

```sh
node scripts/verify-fixture.mjs fixtures/repair-this-quote-bundle.json
node --test tests/quote-repair.test.mjs
```

Or download the [standalone verifier](site/scripts/verify-fixture.mjs) and the JSON from
the workbench. Run `node verify-fixture.mjs repair-this-quote-bundle.json` in that folder.
You can substitute your own downloaded evidence file. A denied run has no after receipt.
The verifier uses Node's crypto library to recompute the bundle, receipt and input digests.
It checks the source slices and replays denial, tampering and an outage. The browser uses
WebCrypto. Both hash UTF-8 JSON with sorted object keys, excluding each object's own
digest when computing it. The clock is fixed for reproducibility.

SHA-256 proves byte integrity of recorded evidence and inputs, not independent truth of external claims.

## More checks

[Prepare a hosted check](https://m1vj.github.io/agentic-proof-web/tools/) for citations, quotes, SEC filings, package licenses or page metadata. Preview the input and price for free. Running an Actor on Apify is a separate paid step.

[Prepare a bibliography audit](https://m1vj.github.io/agentic-proof-web/tools/#references) by pasting up to 25 DOIs, one per line. To compare titles, paste only the data rows from both spreadsheet columns. Leave out the header row. On each row, put the DOI first and, if there’s a title, add it after one tab. Review the JSON before sharing it. Only the optional hosted step checks academic indexes. The listed price is $0.02 per audit event, including partial receipts. Confirm pricing on Apify before running.

Check release material before it ships, and keep a receipt you can verify yourself.

[Try the workbench](https://m1vj.github.io/agentic-proof-web/#workbench) without an API
key or your own data. Under **Samples**, choose **Claim grounding: one unsupported quote**.
The recorded check failed, but the receipt's hash matches. Select **Tamper test**
to see how changing `fail` to `pass` in a copy breaks the match.

VeriWeb is a static website with an agent network built in. It runs deterministic checks
(quotes against their sources, SPF/DMARC/DKIM records) and returns a
`proofgate_receipt_v1` receipt. Each receipt carries a SHA-256 hash over its own canonical
JSON, and the page recomputes that hash in your browser before it shows you anything.

It is built to the [Worldwide Agentic Web MVP Profile 0.3](https://github.com/cognizant-ai-labs/agentic-web/blob/main/docs/worldwide_agentic_web_mvp_spec.md):
the network is published as data, runs in the visitor's browser, and uses whichever model
provider the visitor picks. There is no backend. The whole site is the `site/` folder.

## Two ways to use it

**Workbench, no key.** Paste a source and some quotes, or a domain's TXT records, and run
the check. The page asks before it contacts the verification service, shows exactly what
it will send, and lists every JSON-RPC message in a wire log. Three paid checks (web
release, hreflang, merchant feed) are shown as recorded sample receipts. You can also
paste any receipt to verify its hash, or run the tamper test on one to watch an edit get
caught.

**Agents, your own key.** Add a key for an OpenAI-compatible provider, Anthropic, Gemini,
OpenRouter or Otari in the assistant's settings and ask in plain language. A front agent
routes to one of three specialists, and the specialist calls the same page operations the
buttons call. The receipt goes from the service to the page's ledger. The model reads it
but never writes it.

## The network

| Agent | Job | Instructions on this page |
| --- | --- | --- |
| `verification_orchestrator` (front) | Routes the request and reports the receipt | the three specialists, one partner site |
| `claim_and_citation_auditor` | Quotes against supplied sources | `website_verify_claim_grounding`, `website_get_receipt` |
| `web_and_email_release_auditor` | Email authentication from pasted records; samples for the paid web checks | `website_verify_email_auth`, `website_show_sample_receipt` |
| `supply_chain_and_filing_auditor` | Package and filing diligence | Read the page state and report that no package or filing check ran |

The source is [`site/veriweb_verification.hocon`](site/veriweb_verification.hocon). The
build resolves it to [`site/veriweb_verification.network.json`](site/veriweb_verification.network.json),
which is what browsers load.

The table describes each agent’s instructions. The runtime offers the same page
actions to all four agents. The assistant cannot call CitePulse, StackLens, PkgGuard
or EdgarPulse. The [local builders](https://m1vj.github.io/agentic-proof-web/tools/)
can prepare inputs for those services and link to their separate Apify listings.

The [manifest](site/agent-manifest.json) lists an outbound service,
[ProofGate MCP](https://github.com/M1Vj/proofgate-mcp), for the quote and email
actions. It marks the inbound agent MCP facade as unavailable on this static site.

## Trust boundary

| Rule | Where it lives | Test |
| --- | --- | --- |
| The page asks before contacting another origin. No answer, or no dialog, means no. | `site/js/trust.js`, consent dialog in `site/index.html` | `tests/trust.test.mjs`, `tests/workbench.test.mjs` |
| The runtime asks before loading a partner site. | reference runtime | `tests/isolation.test.mjs` |
| The provider key goes to the chosen router only. | reference runtime | `tests/isolation.test.mjs` |
| A check whose input contains the key is refused before any request. | `site/js/workbench.js` | `tests/workbench.test.mjs`, `tests/site-actions.test.mjs` |
| Requests to the verification service carry no credentials, cookies or referrer. | `site/js/mcp-bridge.js` | `tests/mcp-bridge.test.mjs` |
| No private context (`sly_data`) crosses a boundary: both allow-lists are empty. | the HOCON file | `tests/isolation.test.mjs` |
| One allowed partner origin, closed policy. | `site/agent-manifest.json` | `tests/isolation.test.mjs` |
| 8 model steps per agent; 24 agent calls, 4 partner calls, 90 s per question; depth 5. | HOCON file and runtime | `tests/site-actions.test.mjs`, `tests/isolation.test.mjs` |
| Live checks discard receipts that fail the receipt hash or submitted input hash check. | `site/js/workbench.js` | `tests/workbench.test.mjs` |

The Cognizant runtime [pinned at `a631ef9a`](tools/agentify-website/UPSTREAM.json)
follows redirects when fetching peer manifests and network files without asking again.
It checks the 90-second deadline before agent and peer calls but does not interrupt a turn already in flight.

**Where the key is kept.** The reference runtime saves key profiles to `localStorage`.
On a shared origin such as `<user>.github.io` that storage is visible to every project
under the account. `site/js/tab-vault.js` loads first and moves that one item to
`sessionStorage`, so the key is scoped to the tab and is gone when the tab closes. It is
not kept purely in memory, because the runtime reloads the page after you save a key. Any
script running on the page's origin could still read it, which is why the page loads no
third-party script and sends a Content-Security-Policy.

## Run it

Needs [Bun](https://bun.sh) 1.3 and Node 22 or later. There are no dependencies to install.

```sh
bun run build    # resolve the HOCON, write the generated files, then check them
bun test         # run the offline suite
bun run serve    # http://127.0.0.1:8080, with the hosting headers
```

For the optional browser regression check, run `node scripts/verify-buyer.cjs` with
Chrome and Playwright available to Node. The check serves the page in memory and
blocks external requests. It exercises keyboard focus, validation, downloads and
reset behavior at four viewport widths. It never runs a paid Actor.

The following checks use the network.

```sh
bun run test:live       # the same bridge tests against the hosted ProofGate endpoint
bun run check:partner   # re-check the partner site before you publish
APIFY_PRICES_LIVE=1 bun test tests/hosted-tools.test.mjs  # read public prices only
```

`bun run build` uses the unchanged build script from the
[agentify-website skill](https://github.com/cognizant-ai-labs/agentic-web/tree/main/skills/agentify-website).
Cognizant's standalone validation script is not published yet. Until it is, that build's
check mode, its partner checker and the tests below are the conformance evidence.

## Profile 0.3, section 6

| Interoperability check | Evidence |
| --- | --- |
| Publish a HOCON network and a manifest from a static HTTPS host | `site/`, `tests/conformance.test.mjs` |
| Load and run it in a browser; show the user-selected BYOK path | `site/site.js` mounts the runtime; `tests/isolation.test.mjs` drives the real engine |
| Call an internal agent and a grounded capability | `tests/site-actions.test.mjs` exercises the configured network with a mock ProofGate service |
| After approval, load an exact named network from a second origin | `tests/isolation.test.mjs` |
| The second site never gets the key and cannot change the router | `tests/isolation.test.mjs` |
| Private context is absent at the peer unless a field is named | `tests/isolation.test.mjs` |
| Stop an invalid network, a cycle, an over-budget request and a denied origin | `tests/isolation.test.mjs` |

Separately, `tests/native-mcp.test.mjs` exercises the reference runtime with a
synthetic network and a loopback MCP server. That fixture puts a direct MCP
descriptor in its network. VeriWeb’s configured network has no such descriptor.

The site offers no keyless default model. Section 4 allows that when BYOK is offered, and
a missing key stops the model call with a setup message. The workbench is the keyless path.

## Layout

```text
site/                              the published site
  index.html, styles.css           page and styles
  app.js                           the page's one workbench object
  site.js                          mounts the agent runtime
  site-actions.js                  page operations the agents may call
  bridge/bridge-actions.js         operations shared with other agent sites
  js/receipts.js                   canonical JSON and SHA-256 verification
  js/quote-repair.js               local grounding, decision and evidence
  js/quote-editor.js               journal editor controls
  scripts/verify-fixture.mjs       standalone Node verifier
  js/mcp-bridge.js                 MCP client: initialize, tools/list, tools/call
  js/trust.js                      consent gate, secret guard, call budget
  js/workbench.js                  input rules, checks, receipt ledger
  js/capabilities.js               what is live, paid, sampled or planned
  js/tab-vault.js                  keeps the provider key in the tab
  fixtures/                        recorded receipts and the synthetic journal example
  agent-manifest.json, links.json  public agent files
  veriweb_verification.hocon       network source
  runtime/                         reference runtime, unchanged (Apache-2.0)
tools/agentify-website/            upstream build scripts and templates, unchanged
scripts/record-fixtures.mjs        re-records the sample receipts
tests/                             offline tests and opt-in live checks
```

To re-record only the local CLI samples, use `bun run record --skip-hosted --proofgate-repo ../proofgate-mcp`. This skips the recorder's hosted phase and rewrites the local CLI fixtures in `site/fixtures/`. Use a trusted checkout; this option is not a network sandbox. Put `./` before a dash-prefixed directory name.

## Deploy

**GitHub Pages.** `.github/workflows/pages.yml` builds, tests and publishes `site/`. In
the repository settings, set Pages to deploy from GitHub Actions. Check that the public
agent files are served with `Access-Control-Allow-Origin: *`. Pages cannot set the
worker's Content-Security-Policy header. This site ships no coded tools, so that worker
never starts.

**Cloudflare Pages.** No build command, output directory `site`. `site/_headers` sets
CORS on the public agent files and the policy on the worker.

Either way the site must be served over HTTPS, and nothing may add `X-Frame-Options` or
`frame-ancestors` to `bridge/`: other sites load the bridge in a hidden frame.

## Link to it

Another agentic website can call this network by adding its origin to `allowed_peers` and
`https://m1vj.github.io/agentic-proof-web/veriweb_verification` (or `https://<host>/<path>/veriweb_verification`)
to an agent's tools. On GitHub Pages project hosting, `.well-known/nsdeploy*.json` is served under
`/agentic-proof-web/.well-known/`. Callers get three read-only operations through the bridge: the
capability list and the two free checks. A check sends the caller's texts to this site's verification
service, and each tool description says so.

## Known limits

- Paid checks do not run from this page. It shows recorded receipts and points to the
  hosted listing.
- The page’s ProofGate actions check consent, guard against key leakage, and verify
  receipt and input hashes locally before adding results to the page ledger.
  The calling site asks for consent before contacting the bridge. Each bridge call
  uses a fresh workbench, so its receipt ID cannot reopen a result on the page.
  Receipt lookup and recorded samples are available on the page only.
- Claim grounding finds exact wording. It does not judge truth or paraphrase.
- The partner site is someone else's. Run `bun run check:partner` before publishing.

## License

Site code, tests and fixtures are MIT ([LICENSE](LICENSE)). The runtime, build scripts and
templates are Cognizant AI Lab's under Apache-2.0 and are unchanged ([NOTICE](NOTICE)).
