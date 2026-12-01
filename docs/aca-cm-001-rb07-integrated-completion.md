# ACA-CM-001 RB07 integrated workflow completion

Exact baseline `e33aba7c7f4fd5c0071aab974e76952bbd037580`. Corrective source `2ec3e96b6060796e484354edc7d7f430196b0d54`. Successor branch `aca-cm-001-rb07-integrated-completion`.

## Behavioral reproduction and corrections

| Boundary | Baseline reproduction | Successor behavior |
| --- | --- | --- |
| RB07-A | Removing the execution flag admitted intake despite a pending scheduling journal row. | Call intake always uses the same transaction-scoped tenant and call lock as scheduling. The execution flag cannot bypass journal checks. A definitively absent journal with no dispatch schema and execution disabled still allows intake-only installations. Missing expected storage, relation drift and catalog failures deny intake. |
| RB07-B | A raw rejected status admitted conflicting intake even with an invalid digest. | Only a currently verifiable terminal rejection permits intake for a call with history. Malformed, unclaimed, legacy and insufficiently bound outcomes remain unconfirmed. Unverified history also blocks a new mutation under another operation on that call. |
| RB07-C | A legacy receipt reported as unconfirmed prevented escalation from creating a review. | The locked review path rechecks the validated outcome, writes a verification-only staff request and queues its notification, and links the request in the same transaction. One call has at most one customer request. A repeated review for the same transaction returns the existing link. The provider receipt stays immutable, and review cannot dispatch a new mutation. |

On the unchanged baseline, the reproduction fixture produced one passing setup case and three failed defect assertions. TAP reports the failing parent as a fourth failure. These failures are the expected baseline evidence. [Raw baseline reproduction TAP](evidence/aca-rb07-baseline-e33aba7c.tap)

On the successor, the actual intake controller now says it could not **verify** a save after an uncertain write, which covers committed writes whose acknowledgement was lost. An idempotent retry can confirm recording after verification. It communicates recorded intake only, and the outbox row remains pending. No support route change was needed. Its generated support keys use the distinct `SUP-` namespace.

Inspected the request notification worker and commercial scheduler, billing notification worker, Stripe inbox reconciliation and subscription observation projection, and both scheduling and generic spoken confirmation. The native fixture used a synthetic notification transport that threw, leaving reservation state uncertain and delivery unset. The scoped subscription observation fixture left the invoice unpaid, created no billing notification and granted no entitlement. Payment and notification implementations needed no new feature or source change. Existing delivery and staff recovery gates remain in place.

## Exact-candidate verification

Node 22.16.0 and a byte-identical lockfile dependency install. PostgreSQL 17.12 ran with independent sessions on a private Unix socket with TCP disabled. The fixture observed the advisory lock wait, concurrent intake and review, malformed and historical outcomes, rollback after review linkage, and lost commit acknowledgements for both review and spoken intake. Tests used synthetic data and adapters only.

There is no new migration. Existing intake and scheduling schemas retain their operational prerequisites. Keep the scheduling journal intact if execution configuration is withdrawn. Do not revert to a predecessor admission path while any historical scheduling boundary exists. Hosted verification, migrations, notification delivery, payment and provider acceptance remain on HOLD.

Preserved Original89, R71 P8 H10 U0 pending qualifying evidence, CAP001 CAD0, all operational gates, the December 5/12/31 deadlines, frozen candidates, strict Neon isolation HOLD, privacy adoption HOLD, independent clearance HOLD, and Development Automation separation. Prior onboarding, Stripe and scheduling evidence, 28 focused cases and 27 SARIF artifacts were kept separate. No live calls, payments, notifications, credentials, purchases, production access, activation, merges, deployments or agent dispatch occurred.

The exact successor produced **24 TAP passes, zero failures or skips**. This counts ten new behavioral cases, one TAP parent and 13 selected admission, recovery and voice regressions. The prior baseline test execution used the three reproductions and their setup case. Changed JavaScript syntax and candidate whitespace checks passed.

```sh
node --test --test-reporter=tap \
  --test-name-pattern='RB07|confirmed request|forged context|conflicting duplicate|separate verified tenants|ACA039 records unavailable|ACA021/022/028|CRD05|durable recovery|voice confirmation uses durable|verified staff route|integrated acceptance suppresses' \
  test/aca-rb07-integrated-completion.test.js test/confirmed-request-store.test.js \
  test/scheduling-recovery.test.js test/final-gap-recovery.test.js test/voice-routing.test.js
```

The native fixture used `ACA_RB07_FIXTURE_SOCKET` pointing to the isolated PostgreSQL socket.

- Baseline reproduction TAP SHA-256 `325be7215b499a8a525d07a206a9be728a2a11a5c7b3560114e0f3e35a17ae10`.
- Successor TAP SHA-256 `1bbc15610828b7bc00ab92a149624a7b7b7a9863e26b3f8e63f24a98c168d5aa`. [Raw successor TAP](evidence/aca-rb07-integrated-2ec3e96b.tap)

## Changed-file inventory

```text
M	src/voice/confirmedRequestStore.js
M	src/voice/schedulingProvider.js
M	src/voice/schedulingRecovery.js
M	src/voice/sessionController.js
A	test/aca-rb07-integrated-completion.test.js
M	test/confirmed-request-store.test.js
M	test/voice-routing.test.js
```

The evidence-only commit adds this receipt and the two TAP files and SARIF linked here.

## Exact-candidate security

CodeQL CLI 2.27.6 with JavaScript/TypeScript security-extended analyzed the exact candidate archive. It covered 270 of 270 JavaScript and TypeScript files and 10 of 10 GitHub Actions files, with zero findings and no warning or error notifications. The raw SARIF was checked for source snippets, credential patterns, credential URLs and personal identifiers before publication. PostgreSQL and notification semantics were tested independently through the local fixture.

SARIF SHA-256 `0e1f000dffe67c4ba5e2a4f1c49147a2d2a60c974c546ab1ef224ff215f74077`, 272,424 bytes. [Raw SARIF](evidence/aca-rb07-integrated-2ec3e96b.sarif)
