# ACA-OD-001 integrated operational acceptance

December 2, 2026. Owner-authorized isolated engineering under ACA-GOV-002. Starting branch `aca-gov-002-commercial-successor-20261202` resolved to commit `a65c3bf106cbcace765fd3178de85190b66c74ff` and tree `b332f719287c2ed91b7a94d285952ff4e507f3ee`. The tested source and evidence are committed together on `aca-od-001-integrated-acceptance-20261202`.

## Execution

`npm ci --ignore-scripts --no-audit --no-fund` installed 298 packages on Node.js 24.22.3 and npm 11.19.1. The lockfile SHA-256 is `dc29fbc2bb673045b8f8efda54fb115720a5438d7361ffc2bbd77bb13086d8c4`. Rollback used a Git archive of `2ec3e96b6060796e484354edc7d7f430196b0d54` (tree `3d004dd8c804373f952c2cf0c152c8a5a4e4315f`) and a separate offline npm install from the same lockfile. PGlite 0.5.16 reported PostgreSQL 18.6. The isolated native PostgreSQL 17.12 container listened on loopback port 55434 from official image digest `sha256:1eff563f6c868b9b433566e9f3cf6e5c79fbd3b95bf70ec7277d376cdbfc50d7`. Express 5.2.1, MCP SDK 1.32.2, pg 8.17.1, Twilio 5.11.2 and ws 8.23.0 were installed. [Full direct dependency inventory](dependency-versions.txt) · [Install log](npm-ci.txt) · [Rollback install log](rollback-npm-ci.txt)

| Final run | Pass | Fail | Skip | Evidence |
| --- | ---: | ---: | ---: | --- |
| Focused outcomes, marketplace, Twilio, language and scheduling | 85 | 0 | 0 | [TAP](focused-complete.tap) |
| Native mounted startup, Twilio media and predecessor rollback | 9 | 0 | 0 | [TAP](startup-final.tap) |
| Native PostgreSQL ingress and billing rate limits | 4 | 0 | 0 | [TAP](native-limiter.tap) |
| Native product migrations and verified onboarding | 1 | 0 | 0 | [TAP](native-product-corrected.tap) |
| Total | 99 | 0 | 0 | 96 leaf cases and 3 grouping tests |

Six new leaf cases passed, including five terminal-outcome SQL cases and one mounted synthetic media case. The other 90 leaf cases reran existing coverage, including the expanded OAuth-to-MCP case. The nine debug authorization child cases are existing cases restored by repairing their fixture. The counts cover these four commands and do not claim a full repository run.

```sh
node --test --test-reporter=tap test/marketplace*.test.js test/twilio-*.test.js \
  test/stream-security.test.js test/gov002-*.test.js test/terminal-outcomes*.test.js \
  test/aca042-outcome-integrity.test.js test/commercial-readiness.test.js \
  test/scheduling-recovery.test.js

ACA_FINAL_STARTUP_FIXTURE=1 ACA_FINAL_ROLLBACK_TREE=<rollback-archive> \
  node --test --test-reporter=tap test/aca-final-integrated-startup.test.js
RUN_RATE_LIMIT_CI=1 RATE_LIMIT_CI_DATABASE_URL=<loopback-fixture-url> \
  node --test --test-reporter=tap test/postgres-rate-limit.integration.test.js
ACA_PRODUCT_TEST_PORT=55434 node --test --test-reporter=tap integration/aca-product-postgres.test.js
```

The commands ran with an allowlisted environment. Startup used a local disposable database creator, blocked non-loopback sockets and attached test-only provider adapters. The limiter database had the checked-in draft rate-limit migration. The product test ran with a fresh disposable database and a non-superuser fixture operator with CREATEDB and CREATEROLE. TAP artifacts normalize the workspace prefix and trim trailing whitespace.

## Demonstrated defects and corrections

- Two invalid orderings within one millisecond inflated report successes from two to four. PostgreSQL now compares creation, dispatch claim, resolution and the exclusive cohort end before the driver truncates timestamps. Terminal evidence validation and the operational HOLD remain in effect. The SQL regression also covers tenant isolation for a shared call SID, missing relation and column, denied read, absent or unclaimed receipts, and mismatched tenant, quote and schedule evidence. [Baseline TAP](terminal-baseline.tap)
- The native Twilio fixture seeded `en`, which the registry correctly rejected. It now seeds configured `en-US`. The diagnostics regression used removed inline admin middleware and obsolete JWT claims. It now invokes the actual admin middleware with current claims. The initial focus run had 61 passes and the single diagnostics harness failure. [Startup baseline TAP](startup-baseline.tap)
- On PostgreSQL 17, the native product fixture's non-superuser role creator could create the restricted role but could not assume it. The fixture now grants the transaction-local role's SET privilege to its creator inside the rollback-only transaction. The test verifies the restricted role's permitted read, four denied operations and rollback. Earlier setup attempts exposed missing CREATEROLE and reused fixture data. A clean disposable database reproduced the SET ROLE failure before the correction. [Clean role baseline TAP](native-product-clean.tap)

## Four engineering tracks and commercial implications

| Track | Observed evidence | Operational dependency |
| --- | --- | --- |
| Terminal outcomes and call qualification | Real journal SQL distinguishes verified booking, cancellation, rescheduling, rejection and unknown outcomes. Mounting a synthetic Twilio stream verified signature checks, retry stability, single grant consumption, 160 bytes of μ-law at the transcriber boundary, stop cleanup, tenant-scoped metering and replay rejection. | Real provider scheduling and carrier qualification, controlled pilot outcome and call evidence, and operational support. The media fixture uses synthetic speech adapters and measures no acoustic quality. |
| Global languages | Offline language-batch checks passed. Inventory remains 117 locales and the acoustic baseline remains 10 evaluations. | Additional locale-specific recognition and synthesis evidence and provider qualification before admitting additional locales. |
| Inactive marketplace | Express consent and PKCE exchange issued a token consumed by the real MCP SDK. Actual SQL enforced active membership and tenant scope. Duplicate token parameters and authorization-code reuse were rejected. | Approved issuer and resource infrastructure, security and legal/privacy review where required, and owner authorization for submission or activation. |
| Infrastructure and security | Forked `index.js`, local auth and ingress controls, isolated PostgreSQL roles, migration 008 rollback/reapply and predecessor startup passed. | RB08 hosted database isolation, RB09 exact hosted runtime and stable configuration, RB10 protected custody and incident resolution, and RB12 unresolved security verification. Local TLS option assertions did not exercise a hosted handshake. |

This improves engineering evidence for a paying-customer pilot. Operational clearance, live provider performance and commercial launch authority remain on HOLD. External reviewer availability did not gate isolated engineering. Existing legal/provider obligations and any required independent review remain.

Historical 390 recorded passes, 38 custody passes, 10 acoustic evaluations, 117-locale inventory, Original89 R81 P2 H6 U0, frozen candidates including V6.2, CAP001 CAD0, December 5/12/20/31 deadlines, and Development Automation/Stage2 separation are preserved. No paid usage, hosted database access, compute wake, actual calls, production credentials, live activation, merge, deployment, marketplace submission or workflow dispatch occurred during execution.
