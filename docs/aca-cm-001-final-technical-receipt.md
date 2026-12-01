# ACA-CM-001 final integrated technical candidate receipt

Branch `aca-cm-001-final-technical-candidate`. Started at exact evidence commit `2181cd676c51ed4125572fc0bbed4f7a19a274f5`. Compared to pinned runtime `2ec3e96b6060796e484354edc7d7f430196b0d54`, that starting commit changes five files under documentation and evidence only. Actual source and exact tested commit `2019c2b2203f7c3701e83c5087f3ca5eb5905cb8`.

## Demonstrated corrections

The baseline reported a boot exit for missing dormant Stripe credentials, failed smoke when startup egress was blocked, admitted an unapproved browser origin with HTTP 200 when the historical registry was mocked, and configured the knowledge pool with certificate verification disabled. The defects reproduce in the actual forked entry point.

- `index.js` restores default production origin and header enforcement, scopes CORS to approved origins and requires Stripe secrets only when the Stripe ingress flag is on. Stripe remains inactive by default. The boot path no longer depends on remote language registry access.
- `retriever.js` uses the existing PostgreSQL connection policy. `embeddingManager.js` uses the already configured primary pool instead of its separately permissive pool. No provider calls or external TLS handshakes were made. Local checks verify the actual constructed options and the shared policy's rejection of remote connection overrides.
- The existing product integration fixture now uses the RB07 transactional admission interface. Its already-active database transaction is retained for rollback tests. The fixture port remains loopback-only and defaults to the existing CI port.

## Actual execution

Node 22.16.0 and a clean offline `npm ci` of 298 installed packages from a byte-identical lockfile. Local native PostgreSQL 17.12 accepted loopback only. The real `index.js` process ran from the exact source archive, using an allowlisted synthetic environment and test-only instrumentation that rejected non-loopback connections and mocked OpenAI. No production credentials or configuration were read.

**12 TAP passes, 0 failures or skips**. Seven new mounted or native behavioral subtests plus their parent and four affected regressions. The seven include fail-closed optional Stripe config, no provider startup egress, production origin and headers, strict TLS construction, mounted tenant/admin/financial and WebSocket checks, signed synthetic Twilio routing and idempotent grant issuance, and native 008 rollback/reapply with predecessor startup and preserved authorization and metering. The affected regressions cover the stale product fixture transaction interface, retrieval error redaction, and two shared TLS policy cases. The predecessor rollback alone used one mocked historical registry response. No live calls, media, notifications, payments, credentials, purchases, activation, hosted access, merges, deployments or dispatch occurred.

```sh
node --test --test-reporter=tap \
  --test-name-pattern='exact index.js startup|isolated product migration|retrieval errors|remote database TLS|loopback supports' \
  test/aca-final-integrated-startup.test.js integration/aca-product-postgres.test.js \
  test/voice-logging.test.js test/aca-commercial-security.test.js
```

Selected fixtures used `ACA_FINAL_STARTUP_FIXTURE=1`, a local predecessor archive in `ACA_FINAL_ROLLBACK_TREE`, and `ACA_PRODUCT_TEST_PORT=55434`. The baseline TAP is the earlier mounted reproduction without the later signed callback case and contains expected failures. The 38 historical focused cases and 28 recorded zero-finding SARIF artifacts are separate inventories. No overlapping inventory was counted as unique tests.

## Repository, dependency and secret evidence

All 266 tracked JavaScript module files outside historical vendored dependencies passed Node syntax checks. All ten workflow YAML files parsed with their declared jobs. The candidate source diff passed whitespace checks. The tracked-text review found no high-confidence private-key, GitHub token, live Stripe key, OpenAI project key or AWS access-key pattern in the non-vendored snapshot. The environment file ignore rules and synthetic log canaries were exercised. These checks do not establish secret custody or rotation.

The unchanged lockfile contains 306 SHA-512-pinned entries. Lockfile advisory audit reported **zero**. Existing license evidence for the same lockfile remains applicable. The deployed dependency corpus must come from the lockfile. The historical vendored tree was inventoried and was excluded from runtime acceptance and dependency assurance.

Local CodeQL 2.27.6 analyzed the exact candidate with JavaScript/TypeScript security-extended, covering 272 of 272 JavaScript/TypeScript files and 10 of 10 Actions files. **Zero findings**, with no warning or error SARIF notifications. The raw SARIF and TAP were checked for sensitive values before publication. CodeQL is scoped to the languages and queries run.

| Raw artifact | SHA-256 |
| --- | --- |
| [Baseline reproduction TAP](evidence/aca-final-startup-baseline-2181cd67.tap) | `e0297d869af2053360a48729795c516ea912a90b77bf78f98c1caa02651429a2` |
| [Exact candidate TAP](evidence/aca-final-startup-2019c2b2.tap) | `f98ba50a798c68e9da6d1bf6bb5311b342dffe40bd63f19e96445a600fd319c5` |
| [Exact candidate SARIF](evidence/aca-final-technical-2019c2b2.sarif) | `92875dca41f9920b3d5c57c974b89f6e2c405171547d4ec9eee7859c38e925e3` |
| [Lock advisory audit](evidence/aca-final-lock-advisory-audit.json) | `e1834aec02ac77237c936c5ca0a9dc459657cee6fc7632652b09ea2b91882da3` |
| Existing `package-lock.json` | `dc29fbc2bb673045b8f8efda54fb115720a5438d7361ffc2bbd77bb13086d8c4` |

## Exact changed-file inventory

```text
M	index.js
M	integration/aca-product-postgres.test.js
M	retriever.js
M	src/brain/utils/embeddingManager.js
M	src/brain/utils/langLoader.js
A	test/aca-final-integrated-startup.test.js
A	test/fixtures/aca-final-offline-preload.cjs
```

The evidence commit adds this receipt, the four raw artifacts above, the [exact architecture](aca-cm-001-final-technical-architecture.md), and the [individual Original89 traceability overlay](aca-cm-001-final-original89-traceability.md). The permanent matrix remains R71 P8 H10 U0. The overlay proposes R for ACA004 and ACA005 only.

CAP001 CAD0, Original89 including ACA052, frozen candidates, December 5/12/31 deadlines, strict Neon isolation HOLD, privacy adoption HOLD, independent clearance HOLD, Development Automation separation and all existing operational dispositions remain in force. Hosted configuration, external provider acceptance and restored production data are outside the executed rehearsal.
