# ACA-CM-001 integrated technical acceptance

The candidate starts at [`379bbb90ea48e7a2db8828a1adcf13f1192a3133`](https://github.com/alphineaiinc/aca-realtime-gateway-clean/commit/379bbb90ea48e7a2db8828a1adcf13f1192a3133). The [exact tested runtime](https://github.com/alphineaiinc/aca-realtime-gateway-clean/commit/6e61fdecbc3df6311a3e05444f13518b26b957b1) is `6e61fdecbc3df6311a3e05444f13518b26b957b1`.

## Cumulative delivery and exact-head execution

| Delivery | Inherited tested source |
| --- | --- |
| Tenant scheduling | `eef07a660949755bb3b4fbe85c9821961568b0f8` |
| Quotes, booking and handoff | `6315877c56a3d1e0e36f5b2980de42df37d261bc` |
| Durable recovery and escalation | `a59647999833232c6351f693e66a2ae868577b53` |
| Voice performance | `7d7a0c7a7c4ee5e96ba024cdc6c94b9cd949baf4` |
| Commercial readiness and voice compatibility | `e4df0b58ce40632d59eebdc9caf18ac8063317c1` |
| Pilot readiness | `c49a3a22ff4093ff730ec746a86c5c07c680a012` |
| Dispatch fence, privacy and locale dispositions | `117647afc575b32fdf0950b39f8357e0aa98c9ff` |

Verified these seven SHAs as ancestors of the tested runtime. Their results retain their original SHA bindings. The exact successor ran **12 selected tests, 12 passed, zero failures or skips** in an isolated source export on Node.js v24.22.3 with embedded PostgreSQL and fixture-only providers. Two new cases establish persisted enrollment and revocation after environment removal and pre-claim reconciliation fencing. Ten affected inherited cases cover commercial pricing and support, pilot verification and dispatch, and durable scheduling recovery. No unchanged historical suite was rerun. The two failing pilot fixture cases in the development run required independent setup when their prerequisite tests were excluded. They passed on the exact successor.

The selected regression command is reproducible on the pinned export after installing locked dependencies without scripts:

```sh
node --test --test-isolation=none \
  --test-name-pattern='integrated acceptance|ACA037 validates|ACA050 validates|ACA050 gates|durable recovery|voice confirmation uses durable|verified staff route|ACA077/078|ACA083 persists' \
  test/commercial-readiness.test.js test/pilot-readiness.test.js \
  test/scheduling-recovery.test.js test/final-gap-recovery.test.js
```

Nine changed JavaScript files passed syntax checks. Git whitespace checks passed. Both dependency manifests are byte-identical to the start SHA. `npm ls --depth=0 --json` reported 25 direct packages and no dependency problems in the locked export. The inherited voice harness supplies an explicit synthetic absence check for pilot storage in a future integrated run, and its cases were not rerun in this batch.

An isolated exact-source CodeQL scan completed using official bundle v2.27.6 and JavaScript queries v2.5.2, with the security-extended suite and build mode none. The bundle matched its release SHA-256 `89824352b54c92eaff54dfcd27cfada6cb579a4c09d6668eba01a32d5a63745d`. The checkout archive excluded tracked dependencies. CodeQL reported 245 JavaScript/TypeScript files and 10 action files scanned, with **zero SARIF results**. Candidate SARIF v2.1.0 SHA-256 is `2ce4d8f529a482a687104f9cbd2a59038b7809c1301cc5692d5dfcc76c5a118d`. It was kept as a separate local candidate artifact and did not change the 23 recorded historical SARIF artifacts. No findings were uploaded or dismissed. Independent clearance remains pending. [CodeQL bundle release](https://github.com/github/codeql-action/releases/tag/codeql-bundle-v2.27.6)

The local CodeQL preparation extracts the same pinned source SHA without `node_modules/`, uses `codeql database create --language=javascript-typescript --build-mode=none`, and runs `codeql database analyze` with the bundle's `javascript-security-extended.qls`, SARIF 2.1.0 output and explicit artifact hashing. The repository's existing hosted CodeQL workflow targets other branches and was not invoked. Any separately approved hosted execution must pin the exact source SHA, preserve no-upload mode, and record tool version, file scope and digest.

## Corrected dispatch and recovery boundaries

Provider dispatch checks database enrollment independently of environment settings. Prepared pilot revisions are durable enrollment evidence. The new immutable enrollment table backfills those tenants and records environment-enrolled tenants when the managed boundary is evaluated. An enrolled tenant requires explicit runtime enablement, current release authority, a matching verified endpoint and any applicable recovery prerequisites. Removing both environment controls cannot make an enrolled tenant unmanaged. A confirmed absence of pilot tables preserves unmanaged provider compatibility when no pilot configuration requests the capability. Database failures deny outward scheduling activity. The readiness route serializes status reads against tenant updates. A revoked revision returns `status: "revoked"` and `dispatchAuthority: "revoked"`. Configuration history remains separate from authority.

A reservation alone cannot perform a reconciliation lookup. Only the first acknowledged reservation may commit one immutable dispatch claim. Once the claim is committed, dispatch and reconciliation share the call lock. Whichever reaches the provider boundary first owns that local operation until its outcome and receipt are recorded. If reconciliation records a terminal receipt before dispatch, the dispatcher suppresses the mutation. While the dispatch transaction holds the lock, busy reconciliation remains uncertain. A process failure after the committed claim has no automatic mutation replay. Historical rows without a proven claim are review-only and are not backfilled from timestamps.

Local ordering cannot establish provider processing. The provider must make its terminal rejection final and fence any later or in-flight execution for the same key. It must authenticate the original endpoint, use the exact tenant, operation, digest and idempotency key, and prove that lookup never mutates state. Provider identity, hosted database lock behavior, crash recovery and independent clearance remain unverified.

## Migration and release inventory

1. Preserve base tenant/routing, request/outbox, verified notification recipient and business membership migrations `007`, `009`, `010` and `011`. Keep the existing authorized outbox and recipient gates. The later notification reservation migration `018` remains under its separate delivery gate.
2. Order the inactive drafts as `draft_aca_scheduling_recovery.sql`, `draft_aca_pilot_readiness.sql`, `draft_aca_pilot_dispatch_fence.sql`, then `draft_aca_integrated_dispatch_acceptance.sql`. The last draft depends on pilot revision history and the journal. Embedded PostgreSQL applied this ordering in the focused fixtures. No live migration or cloud database access occurred.
3. Grant only the reviewed read, insert and specific journal update privileges needed for the scoped tenant lock, evidence, revocation and claim paths. Verify DDL, constraints, rollback and isolation with authorized synthetic data in a separately approved hosted environment. Keep provisioning, pilot readiness, provider endpoints, recovery capabilities, billing, demo/support and notification activation under their existing explicit controls.
4. Before rollback, suspend new scheduling provider dispatch and keep journal, revocations, enrollment and historical provider identity available. Reconcile or review pending cases, preserve checkpoints outside the rollback domain, and verify restored state before permitting dispatch. An older binary or a restored database without enrollment tables cannot enforce this successor's fence. Do not remove the protections while an affected endpoint can receive a mutation.
5. No frozen branch was repointed. Independent clearance, live pilot calls and outcomes, privacy adoption, provider, language and commercial readiness, actual hosted controls and CodeQL disposition remain separate HOLD gates.

## Individual evidence and WhatsApp

The [remaining 42 review](aca-cm-001-integrated-original42.md) matches individual historical TAP results when available and pins all rows to the prior assertion or source. Fourteen earn restricted evidence in a candidate overlay, while 28 remain provisional. The permanent **R37 P42 H10 U0** baseline is preserved. The promotion is evidence classification, with no operational acceptance. Original89 including ACA052, CAP001 CAD0, the historical 2597/2641 inventory, the separate 407/326/396/5/5/5/4/4/6 executions, and December 5/12/31 targets are unchanged.

Historical WhatsApp artifact 15336605288 is tied to `b93c3a0b5f89732a1d7cb766a782379f4220ace1` and run 46326339779. The archive SHA-256 was reverified as `c0f4515dfa4f1d179c605b6e99a2c57fc008114cb2e1108f31a6977ae10c3472`. SARIF 2.1.0 contains six `js/missing-rate-limiting` findings at three actual registrations. The assign and resolve route lines 24–25 have two each, and staff overview line 18 has two. Each route installs the same custom ingress limiter before verified business authorization. That code implements a per-IP process-local budget and a bounded bucket map. CodeQL did not recognize the custom middleware in this scan. Source establishes that the registrations use a limiter. The flagged factories do not configure a shared or distributed budget. Mounted topology, proxy identity, any outer limits, coverage and analyzer recognition still require independent review. The bare handler uses located at that exact SHA are synthetic integration fixtures, with no production mount shown for the flagged staff routers. The historical security job remains failed. ACA052 remains evaluation-only. [SARIF artifact](https://github.com/alphineaiinc/aca-realtime-gateway-clean/actions/runs/46326339779/artifacts/15336605288) · [Handoff routes](https://github.com/alphineaiinc/aca-realtime-gateway-clean/blob/b93c3a0b5f89732a1d7cb766a782379f4220ace1/src/messaging/whatsappHandoff.js#L21) · [Overview route](https://github.com/alphineaiinc/aca-realtime-gateway-clean/blob/b93c3a0b5f89732a1d7cb766a782379f4220ace1/src/messaging/whatsappStaffOverview.js#L16)

## Changed files

| File | Change |
| --- | --- |
| `migrations/draft_aca_integrated_dispatch_acceptance.sql` | Durable enrollment, historical backfill and immutable mutation claim. |
| `src/security/pilotReadiness.js` | Persisted enrollment and current authority status. |
| `src/routes/tenant.js` | Serialize readiness status and classify unavailable storage. |
| `src/voice/schedulingProvider.js` | Check persistence before all provider sends and verify the locked claim. |
| `src/voice/schedulingRecovery.js` | Commit one dispatch claim and serialize lookup, dispatch and terminal persistence. |
| `test/final-gap-recovery.test.js` | Two focused integrated cases and fixture migration compatibility. |
| `test/commercial-readiness.test.js`, `test/pilot-readiness.test.js`, `test/scheduling-recovery.test.js` | Bind affected tests to corrected assertions and draft dependencies. |
| `test/voice-routing.test.js` | Retain synthetic provider isolation under the new unconditional persistence probe. |
| `docs/aca-cm-001-original-story-acceptance-matrix.md`, `docs/aca-cm-001-integrated-original42.md`, `docs/aca-cm-001-integrated-technical-acceptance.md` | Record exact evidence, individual dispositions and release prerequisites. |
