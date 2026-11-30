# ACA-CM-001 CRD-001 successor evidence

Branch `aca-cm-001-critical-release-defect-closure`. Permanent acceptance starts at `edb17502e12a3105ea93b94e3fbbcdc7800f0616`. Compared with the historical tested runtime `bd6c7f76c06bb30372c6e16718a93370a8b6b047`, only the final functional closure overlay, original story acceptance matrix, and successor architecture audit differ. The previous delivery evidence `10df7a982f9ba1bd3575b8c2634e478318f3c0cf` differs from that historical runtime only in the final functional closure overlay and successor architecture audit. The new tested runtime is `34b4452b1b789b0a3105f061ccc6dd0f76a4a5b4`. This evidence commit carries documentation only.

## Proposed individual acceptance overlay

| Package | Story | Disposition | Source and behavioral evidence |
| --- | --- | --- | --- |
| CRD01 | ACA087 | PARTIAL | `d8ac68afb2cf833a09cd7bcd7a9dc0adb1e924ac` removes registration-time writes and issuance, validates policy and uses verified business membership. Mounted denial fixtures cover forged ownership, missing agreement, invalid policy, cross-tenant claims and concurrent normalized email variants with zero partner writes. Successful onboarding, transactional rollback and durable normalized uniqueness for an enabled path need a tenant-bound partner ownership authority and an adopted agreement version with explicit, verified acceptance by that identity. Existing rows were untouched. |
| CRD02 | ACA059 | PARTIAL | `e8656c1aee917120a30a48ec2067d534bf74a187` brings mounted legal acceptance and payout history under partner-specific HS256, active status, expiry, purpose and ID verification. Admin payout operations require a distinct issuer, audience, purpose and subject under the existing application signing boundary. Both rate-limit layers remain. The legal document download is public. Verified payout execution returns 503. Legacy role-only tokens are rejected on these protected routes. The repository has no approved production issuance path for the new claims, and the legacy monitoring and leaderboard verifiers are outside this route correction. |
| CRD03 | ACA080 | PARTIAL | `e92f1225583f25ac2d3aaf0d0816b8206ff10f13` uses the signed inbox and PostgreSQL identity binding. Exact payload replay is idempotent across router reload and a differing payload under the same event ID receives 409. Same-subscription owner conflicts, invalid terminal events and evidence after a terminal event produce unknown observations. Verified provider account fencing and canonical subscription reconciliation, including authoritative ordering and cancellation semantics, remain required. The endpoint reports observations only and grants no entitlement. |
| CRD04 | ACA018 | PARTIAL | `240c8301f7285702acdd468906d93856446ed4b8` recovers the frozen scheduling approach from `6bd54f01`, `70ced315`, `d5972834` and `8fd82d73`. The successor uses the immutable verified tenant workflow timezone for configured date/time actions. Synthetic checks cover unique UTC conversion, gaps, repeated clocks, wrong or missing zones, caller override, tenant isolation and digest binding. Natural-language intake remains available. Provider dispatch requires an explicit unambiguous local date and time. External provider evidence must establish that it uses the bound UTC instant and timezone and supports the receipt and fencing contract. |
| CRD05 | ACA021 | PARTIAL | `89039166065f8281317862716706838200d172f4` binds generic intake persistence to an immutable snapshot and the verified Twilio path to the exact current playback mark. An interrupted read-back and its late mark cannot authorize a stale yes. Other workflows have not received equivalent end-to-end confirmation coverage. |
| CRD05 | ACA022 | PARTIAL | The same source commit preserves the existing correction and decline invalidation and coalesces duplicate intake confirmations. The caller-turn regression covers fresh read-back after correction, decline plus stale yes, failed persistence and coalesced retry. |
| CRD05 | ACA028 | PARTIAL | Durable intake speaks only of a recorded request. Existing synthetic scheduling tests cover ambiguous acknowledgement, booking retry, failed or lost staff-write acknowledgement and replay. Payment and notification terminal outcomes were not newly established. |
| CRD06 | ACA054 | PARTIAL | `34b4452b1b789b0a3105f061ccc6dd0f76a4a5b4` mounts the existing administrative router before public static serving. The test executes the registration from `index.js` in a loopback app and checks unauthorized and wrong-role access, authenticated data, protected HTML, encoded static denial, intentionally unavailable diagnostics and the unaffected public business page. The browser shell does not yet have an approved administrative sign-in or same-origin credential delivery. |
| CRD06 | ACA016 | FIXED | The same commit fixes the demonstrated scheduling repeat when extraction supplies no new value for the last requested field. The regression checks the initial question, the clarification, then progression to the next missing input. This is a bounded defect disposition. |

## Scope and rollback

No schema change is required for this successor. Existing business identity, partner, rate-limit, and signed Stripe inbox tables remain runtime prerequisites on the corresponding paths. Dated scheduling requires an IANA timezone in the active verified workflow configuration and a date/time pair. Pending scheduling recoveries retain their original digest and provider binding. Keep their rows and reconcile pinned operations without issuing a new mutation. Roll back only with partner registration independently blocked and dated provider traffic fenced. The predecessor has permissive partner registration and can dispatch without an authoritative timezone. No hosted rollback or migration was exercised.

Original89 including evaluation-only ACA052 and its six historical WhatsApp findings, permanent R63 P16 H10 U0, technical evidence association 79/89, and all 89 operational HOLD dispositions are retained. Historical inventories remain separate at 407/326/396/5/5/5/4/4/6/12/26/1 and 2597/2641. Retain 23 historical SARIF artifacts, 38 historical synthetic custody tests, Windows receipt 7209560682, all frozen candidates, and Development Automation and Stage2 separation. No promotion of the permanent matrix was made.

Operational HOLDs include Neon strict isolation, Render configuration, independent custody, privacy and agreement adoption, hosted migration and concurrency, provider fencing and independent clearance. Deadlines remain December 5 technical completion, December 12 operational acceptance and December 31 incorporation. CAP001 additional expenditure CAD0. Repository publication and read-only tool and dependency downloads used existing access. Runtime tests used synthetic fixtures and loopback or in-process adapters.

## CRD07 exact-successor security evidence

**FIXED for the technical execution requirement.** This disposition applies to the tested runtime and the listed checks. Operational clearance remains on HOLD.

- Node 24.22.3 ran 89 passing assertions across 13 affected test files with zero failures or skips. This run includes 14 assertions in the new focused fixtures and 75 affected regressions and extended existing fixtures. The prior 26 and 1 inventories remain historical. The run used locked dependencies from an isolated installation instead of repository-vendored modules.
- All 26 changed JavaScript files passed `node --check`. The acceptance-to-runtime diff passed `git diff --check`.
- A clean `npm ci --ignore-scripts --no-audit --no-fund` installed 298 packages for this platform. All 306 lock entries declare SHA-512 integrity. The lockfile SHA-256 is `dc29fbc2bb673045b8f8efda54fb115720a5438d7361ffc2bbd77bb13086d8c4`.
- The npm lockfile advisory audit returned zero reported advisories. The license inventory contains MIT, Apache-2.0, BSD-3-Clause, BSD-2-Clause, 0BSD, ISC, MIT-0 and MIT AND Zlib. The three absent lockfile license fields were checked against installed package notices. Busboy, png-js and streamsearch carry MIT license text.
- CodeQL CLI 2.27.6 with JavaScript query pack 2.5.2 ran the bundled security-extended suite in build mode none on an exact Git archive of the runtime commit. It reported coverage of 260 of 260 JavaScript/TypeScript files and 10 of 10 GitHub Actions files, zero results, and no warning or error SARIF notifications. There are no findings to assign or suppress for this run.
- The raw SARIF was checked for source snippets, credential patterns, credential URLs, emails and phone-like values before publication. The invocation contains sandbox-local scan paths. The [downloadable SARIF](evidence/crd-001-34b4452b.sarif) is 265,331 bytes. SHA-256 `93024d4d0cd912f082a7078e1dadad5ed3fcf47e84053d082ad2efd2ce7c5d5a`. The historical evidence inventory remains separate.

Exact test command from the successor snapshot

```sh
node --test test/crd01-partner-onboarding.test.js test/crd02-partner-routes.test.js \
  test/crd03-stripe-inbox.test.js test/crd04-scheduling-time.test.js test/crd06-dashboard.test.js \
  test/aca-final-partner-access.test.js test/aca-final-subscription-observation.test.js \
  test/stripe-webhook-idempotency.test.js test/temporal-slot-policy.test.js \
  test/pilot-readiness.test.js test/scheduling-recovery.test.js \
  test/voice-routing.test.js test/workflow-corrections.test.js
```

## Exact changed-file inventory

Runtime changes relative to permanent acceptance

```text
M	index.js
A	src/auth/adminAuth.js
M	src/auth/partnerAuth.js
M	src/brain/subscriptionOverview.js
M	src/routes/dashboard.js
M	src/routes/partner.js
M	src/routes/partnerLegal.js
M	src/routes/partnerPayout.js
M	src/routes/stripeWebhook.js
M	src/routes/twilio.js
M	src/security/privateStaticGuard.js
M	src/voice/clusterSchemaLoader.js
A	src/voice/scheduleTimePolicy.js
M	src/voice/schedulingProvider.js
M	src/voice/schedulingTurn.js
M	src/voice/sessionController.js
M	test/aca-final-partner-access.test.js
M	test/aca-final-subscription-observation.test.js
A	test/crd01-partner-onboarding.test.js
A	test/crd02-partner-routes.test.js
A	test/crd03-stripe-inbox.test.js
A	test/crd04-scheduling-time.test.js
A	test/crd06-dashboard.test.js
M	test/pilot-readiness.test.js
M	test/scheduling-recovery.test.js
M	test/voice-routing.test.js
```

The evidence-only commit adds this overlay and `docs/evidence/crd-001-34b4452b.sarif`.
