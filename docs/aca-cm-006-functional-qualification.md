# ACA-CM-006 functional qualification

The review candidate is `ae27b972425c4d0947d5c33b1e7033a9e0e3ec3c`, tree `b93889a3afb9ae78b4ce2fa40ffe51f21b9ab654`. It descends from CM005 evidence `87e847f3a9ad211a0b6095882d7acd0cf4cbb1f6` and runtime `bc05d21a82da76ff6f2824ed07f44f2f81d5068b`.

## Verified behavior

| Surface | Native result | Open fixed445 exit and missing evidence |
| --- | --- | --- |
| Verified business onboarding | An expired challenge waiting for its PostgreSQL row lock created no identity and remained unconsumed. The same mounted route provisioned a fresh challenge and left voice routing and notifications inactive. | ACA-055 M4/M5 require hosted recipient-mailbox verification and authorized actual tenant provisioning. |
| Commercial payment intake | Concurrent matching signed deliveries produced one inbox row. A change to Stripe's pending delivery count was accepted as a duplicate. Conflicting payment facts received HTTP 409 and the original inbox record was preserved. | ACA-079 M5 requires contracted geography, refund authority, and actual settlement qualification. ACA-080 M5 requires renewal, cancellation, and downgrade reconciliation under adopted policy. This batch exercised the payment inbox. |
| Tenant routing status | Following workflow-definition deactivation, the verified tenant's existing HTTP status route reported the workflow inactive and returned only that tenant's number. | ACA-033 M5 requires the actual tenant profile against approved configuration. ACA-063 M5 requires hosted role-by-route coverage and effective PostgreSQL grants. ACA-071 M5 requires separately verified hosted isolation and grants. |
| Scheduling recovery and voice | Pending staff review stayed visible until the cancellation outcome was recorded. The mounted staff endpoint and voice turn then returned the confirmed cancellation, with the review link retained and no provider dispatch. The other tenant could not act on the transaction. | ACA-053 M5 requires selected-provider idempotency and read-only outcomes. ACA-066 M5 requires actual provider ambiguity and hosted recovery. |

## Reproduction

The five cases ran on Node.js 24.22.3 and native PostgreSQL 17.12. PostgreSQL listened on a private temporary Unix socket. Express listened on loopback. Stripe signatures used a synthetic local key. The voice case exercised the production turn handler against a fixture journal.

```sh
ACA_CM006_PG_BIN=/path/to/postgres17/bin node --test --test-reporter=tap integration/aca-cm-006-functional-postgres.test.js
```

Four defects reproduced on the predecessor. The fresh challenge case passed there. During candidate verification, the new scheduling fixture needed a JSON journal payload for the existing immutability trigger. The final successor passed all five cases with zero failures and zero skips. The [native TAP](aca-cm-006-functional-native.tap) has SHA-256 `fd478ebffdb749549f6cc8360e72347ad2c0da78a2854191b3235daac29a748b`.

CM005's three native regression passes and earlier qualification evidence were carried forward. Completed historical tests repeated in CM006 total zero.

## Disposition

Engineering remains 364/445, independent acceptance 76/89, and operational qualification 1/89. This batch closes zero of the 81 open engineering milestones. The permanent R37 P42 H10 U0 and separate candidate R51 P28 H10 U0 dispositions retain their prior scope.

The changes use the existing tables and route gates. The release review must confirm effective hosted grants, including the payment intake role's ability to compare its stored inbox payload. There were no hosted connections, provider mutations, production actions, or additional expenditure. ACA025 was outside this execution.
