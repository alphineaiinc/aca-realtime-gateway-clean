# ACA-CM-001 final functional closure evidence overlay

The runtime candidate is `bd6c7f76c06bb30372c6e16718a93370a8b6b047` on `aca-cm-001-final-functional-closure`, based directly on the permanent matrix `5fd82411b282bf95380ac0dcc86d4bd88e42b7c9`. The original integrated runtime `6e61fdecbc3df6311a3e05444f13518b26b957b1` differs from that matrix only in five documentation files. The original acceptance and infrastructure receipts are `c1bddbf119df997f15e24381ece478454c5c0936` and `72d9a64e44d8642cf2ef4118697133645d1a8bd5`. See the [release architecture and audit](aca-cm-001-successor-architecture-audit.md).

## Individual dispositions

The work below establishes scoped behavior on the runtime SHA. Independent and operational acceptance remain open. Only ACA057 is proposed for a restricted supporting-evidence promotion on this overlay, subject to independent acceptance. This proposal does not change the permanent baseline.

| Story | Gap and exact candidate disposition | Assertion or remaining blocker |
| --- | --- | --- |
| ACA001 | Evidence-only audit advanced. Mapped the release entry point, dependency manifests, availability, trust boundaries and incomplete behavior. | Architecture audit records exact findings. Exhaustive third-party license/advisory closure and successor security analysis remain open. |
| ACA005 | Evidence-only documentation delivered. | Architecture maps actual startup, voice, routing, knowledge, scheduling, persistence, notification, dashboard, billing and recovery. Retain P pending review. |
| ACA016 | Functional correction in `src/voice/sessionController.js`. | `test/voice-routing.test.js` verifies an unchanged missing slot gets a repair, an exact repeated non-answer after repair emits no speech, state stays unchanged, and a real answer advances. Exhaustive loops across scheduling branches remain open. |
| ACA018 | Functional correction in `src/voice/temporalSlotPolicy.js`, `slotEnforcement.js` and `workflowStateEngine.js`. | `test/temporal-slot-policy.test.js` verifies invalid explicit calendar/clock values, short ambiguous dates and malformed zone strings are rejected, preserves supported natural-language intake, and exercises both validation boundaries. Frozen PR185/186 evidence covers tenant-zone conversion and DST only on its own SHA. Integrated trusted timezone and DST conversion remain open. |
| ACA021 | Functional correction in `src/voice/sessionController.js`. | `test/voice-routing.test.js` exercises current authoritative configured fields and a corrected name, excludes the superseded name and observes no write before confirmation. Broader summaries and localization remain open. |
| ACA022 | Functional correction in `src/voice/sessionController.js`. | The same focused test exercises decline, a subsequent yes without authority, correction and a fresh confirmed write. Existing configured scheduling and 13 workflow-correction regressions passed. Full workflow-by-workflow confirmation coverage remains open. |
| ACA028 | Evidence-only advancement on durable intake completion. | The caller-turn fixture observes a failed save and verifies failure wording and zero writes before an explicit retry. Affected scheduling cases verify bound availability, cancel/reschedule acknowledgements and durable staff handoff. Separate payment and notification completion paths and hosted terminal-provider outcomes remain open. |
| ACA054 | Route audit and functional correction to the billing dashboard. | The architecture audit compares `index.js` mounts with dashboard assets and endpoints. The billing script previously failed to parse and referenced missing invoice routes. The focused DOM fixture checks parsing, rendering the ledger amount and authenticated calls to the existing history and private document routes. Legacy admin backing routes, full browser and deployment availability remain open. |
| ACA057 | Functional restoration of the approved metering-based history and request status summary. Propose R on this overlay. | `test/aca-final-call-history.test.js` mounts the current tenant router and uses embedded PostgreSQL to check same call ID across two tenants, denied overrides and inactive or wrong-purpose tokens, minimized response, no-store and database failure. `test/business-dashboard-session.test.js` checks stale-account suppression, history unavailable state and logout clearing. Historical basis `e76c634b`, `eec55b16`, `21ee4d8e`. Only metered Twilio-shaped records are covered. |
| ACA059 | Functional hardening of `src/auth/partnerAuth.js`. | `test/aca-final-partner-access.test.js` checks active role, partner-key binding, algorithm and denial after deactivation. Tenant membership denial is exercised on the history route. A consistent staff/admin/partner matrix across legacy payout/legal and other APIs remains open. |
| ACA080 | Functional restoration of prior read-only subscription event observations in `src/brain/subscriptionOverview.js` and the authenticated billing router. | `test/aca-final-subscription-observation.test.js` uses embedded PostgreSQL for ownership separation, duplicate-time ambiguity, malformed times, cancellation ordering, connected/test account exclusion and absence of entitlements. Historical webhook source evidence covers event-ID claiming. Authorized lifecycle transitions, action reconciliation, and full route/provider lifecycle acceptance remain open. |
| ACA087 | Functional gap remains. | `src/routes/partner.js` provisions from submitted email and region without identity proof, tenant ownership binding or trustworthy agreement acceptance. The SQL uniqueness constraint and payout reservation evidence do not establish duplicate-safe onboarding. A verified partner onboarding flow within the existing identity and agreement boundaries is still required. |

## Focused executions

Node v24.22.3, locked PGlite 0.5.16, in-process providers and loopback fixtures only. The initial affected run ended at 24/25 when an existing cancellation fixture checked the provider call before its asynchronous readiness query had yielded. The fixture now waits for its synthetic callback before checking coalescing. The shared runtime run at `8ee38f774fbc6298a60038b77a41dc263e3cfe99` passed **26/26**, zero failures or skips. The only subsequent runtime change is the billing dashboard HTML. The new billing dashboard test passed **1/1** at `bd6c7f76c06bb30372c6e16718a93370a8b6b047`, after reproducing the original parse error. The 26 assertions were reused because their source and dependencies did not change. JavaScript syntax checks on every changed JavaScript file and `git diff --check 5fd82411 HEAD` passed. Inventories below remain historical and separate.

```sh
env -u DATABASE_URL -u STRIPE_SECRET_KEY -u STRIPE_WEBHOOK_SECRET -u TWILIO_AUTH_TOKEN \
  OPENAI_API_KEY=synthetic-local-test-only node --test --test-isolation=none \
  --test-name-pattern='ACA016 repeated|ACA021/022/028|explicit workflow intent|ACA025 routes final|ACA026 dispatches|ACA039 records unavailable|ACA057 mounted|dashboard account switching|subscription observations|impossible explicit|valid explicit|workflow and session|required-slot|explicit correction wins|ACA059 only' \
  test/voice-routing.test.js test/temporal-slot-policy.test.js test/workflow-corrections.test.js \
  test/aca-final-call-history.test.js test/business-dashboard-session.test.js \
  test/aca-final-subscription-observation.test.js test/aca-final-partner-access.test.js
```

The billing dashboard check ran with `node --test --test-isolation=none test/aca-final-billing-dashboard.test.js`.

## Changed files and rollback

| Commit | Files and effect |
| --- | --- |
| `4d2710e4`, `f9efe3ad` | `src/voice/sessionController.js` and `test/voice-routing.test.js` update correction and decline handling and break unchanged intake prompt loops. |
| `138533ef` | `src/routes/tenant.js`, `src/voice/callHistory.js`, `public/dashboard/business.html`, `public/dashboard/business.js`, `test/aca-final-call-history.test.js`, `test/business-dashboard-session.test.js` integrate the history path and UI. |
| `f4f87aa6` | `src/voice/slotEnforcement.js`, `src/voice/workflowStateEngine.js`, `src/voice/temporalSlotPolicy.js`, `test/temporal-slot-policy.test.js` reject explicit invalid/ambiguous values at confirmation. |
| `f1bf3c5b` | `src/routes/billing.js`, `src/brain/subscriptionOverview.js`, `test/aca-final-subscription-observation.test.js` expose tenant-bound observations of existing events. |
| `999f68ae`, `8ee38f77` | `test/voice-routing.test.js` adds failed-save assertions and makes the synthetic provider coalescing test wait for its callback. |
| `cff8a61e` | `src/auth/partnerAuth.js`, `test/aca-final-partner-access.test.js` enforce the existing partner credential boundary. |
| `bd6c7f76` | `public/dashboard/billing.html`, `test/aca-final-billing-dashboard.test.js` fix invoice rendering and connect the existing private ledger endpoints. |

There are no successor migrations or lockfile changes. History reads the existing analytics and customer request tables. The subscription projection reads the existing inbox and customer identity draft schema and returns 503 when missing. Partner access uses the existing `partners.status` field. Rollback to the matrix source needs no schema reversal for these changes and removes these read paths and guards. Integrated deployment rollback still requires suspending provider dispatch, retaining enrollment, claims, revocations, receipts and original provider bindings, then verifying restored data and configuration before re-enablement. The security impact is limited to tenant-scoped reads and stricter partner checks plus conversational authority handling. Exact-successor scan and independent clearance remain open.

## Remaining operational HOLDs

Retain all 89 operational HOLD dispositions, including ACA002 hosted runtime/configuration, ACA003 infrastructure disposition, ACA004 live baseline calls, ACA061 independent credential custody, ACA075 hosted rollback/restoration, Neon strict system database isolation, Render stable credential configuration, hosted migration/concurrency, authenticated provider terminal rejection and fencing, privacy/commercial agreement adoption, independent clearance, live pilot and commercial acceptance. No hosted services or outside providers were contacted for functional execution. CAP001 additional expenditure CAD0.

The ten H stories remain ACA041, ACA042, ACA043, ACA045, ACA046, ACA052, ACA076, ACA085, ACA086 and ACA089. ACA052 remains evaluation-only. Its six historical WhatsApp SARIF findings remain separate under the original integrated receipt. The integrated candidate SARIF at `/workspace/scratch/aca-integrated-6e61fdec.sarif` was absent. The recorded SHA-256 is `2ce4d8f529a482a687104f9cbd2a59038b7809c1301cc5692d5dfcc76c5a118d`. No recovery scan or substitute artifact was produced.

Permanent baseline R62 P17 H10 U0, original89 with the approved ACA052 extension, technical evidence association 79/89, restricted evidence 62/89, historical inventories 407/326/396/5/5/5/4/4/6/12 and 2597/2641, 23 historical SARIF artifacts, 38 synthetic custody tests and Windows receipt 7209560682 remain in force. December 5 technical completion, December 12 operational acceptance and December 31 incorporation deadlines are retained.
