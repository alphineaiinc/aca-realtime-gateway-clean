# ACA-CM-001 RB05 Stripe financial closure

Starting consolidated evidence `2b3ab9384cfd9a38ec1581faec86597944c128f8`. Exact tested source `645487cb9293ed4987a0eec86e296a0b39d03eda`. Successor branch `aca-cm-001-stripe-financial-closure`.

## Verified changes

- Provider authority binds the existing verified tenant and customer identity to a Stripe platform account, currency and mode. Invoice binding verifies the SDK's current account and canonical invoice before writing, with a tenant, amount and authority check in the insert and a database foreign key. Legacy bindings lack this authority and cannot settle.
- The existing disabled-by-default webhook requires trusted platform account and mode configuration. Signature verification precedes insertion. A scoped accountless Stripe platform event is stored with its configured account, while Connect and organization-context events and mode mismatches are rejected. Event ID claim and inbox write remain atomic. Exact duplicates match the stored payload and account.
- Explicit subscription reconciliation locks a prebound subscription for the account and mode, verifies bound customer and currency, and sorts durable signed evidence by provider event time. Stale history cannot advance a cancellation. Contradictory same-second states, malformed ordering, and attempted resurrection quarantine the observation. Projection and inbox disposition commit together. Billing reads just the scoped observations with no-store, no entitlements and no authoritative-current-state claim.
- Explicit invoice reconciliation checks the account and currency fence before local settlement and queues one notification transactionally. There are no new financial executors, Stripe writes, live calls, charges, refund paths or activation changes.

## Executed evidence

Node 22.16.0 with dependencies from a prior clean offline install of the byte-identical lockfile. PostgreSQL 17.12 used separate local sessions and a private Unix socket with TCP disabled. Stripe SDK calls were synthetic responses or local signature generation and verification. The actual Stripe webhook router was mounted on loopback. The billing projection was exercised directly. The SQL draft ran only against isolated fixtures.

Six new behavioral subtests covered scoped verified invoice binding and duplicates, webhook rejection and concurrent replay, scoped out-of-order reconciliation across sessions, cancellation and resurrection, stale and same-second events, and injected rollback of both subscription and invoice reconciliation. The suite passed **19 TAP assertions**, including the six new behavioral subtests, their parent and twelve targeted regressions. Zero failures or skips. The targeted five-file regression selection was needed because the provider-verification, binding, reconciliation, webhook ingestion and observation source contracts changed. The rest of the sixteen accepted focused cases were reused as prior evidence. Node syntax and base-to-candidate whitespace checks passed. [Raw TAP](evidence/aca-rb05-stripe-645487cb.tap)

```sh
node --test --test-reporter=tap test/aca-rb05-stripe-financial-closure.test.js \
  test/verified-stripe-binding.test.js test/stripe-invoice-binding.test.js \
  test/stripe-reconciliation.test.js test/crd03-stripe-inbox.test.js \
  test/aca-final-subscription-observation.test.js
```

The new native test requires `ACA_RB05_FIXTURE_SOCKET` pointing to the isolated fixture PostgreSQL Unix socket.

## Operational HOLD

No hosted migration or authority data was applied. Before any operational use, the draft requires migrations 012–014 and the existing customer identity draft, controlled ownership of provider authority and subscription binding rows, an independently verified platform account and endpoint mode, and hosted grant and migration review. Historical events and invoice bindings with missing provenance are excluded. Any backfill needs verified provider evidence. Platform observations remain scoped signed evidence. Canonical provider lifecycle, connected/organization account semantics, financial activation, hosted concurrency and independent clearance remain on HOLD. Keep webhook and explicit reconciliation disabled during any rollback to an account-unscoped predecessor. Retain inbox, binding, and local settlement records.

CAP001 CAD0, Original89, R71 P8 H10 U0 pending evidence-based reclassification, frozen candidates, December 5/12/31 deadlines, strict Neon isolation HOLD, privacy adoption HOLD, independent clearance HOLD and Development Automation separation are preserved. Previous commercial evidence and the 25 recorded SARIF artifacts are retained separately.

## Exact-candidate security and digests

CodeQL CLI 2.27.6 with JavaScript/TypeScript security-extended ran on the exact Git archive. Coverage was 268 of 268 JavaScript/TypeScript and 10 of 10 Actions files. Zero findings and no warning or error notifications. The raw SARIF was checked for snippets, credentials, credential URLs, and personal identifiers before publication. SQL boundaries were exercised separately by the isolated PostgreSQL tests.

- TAP SHA-256 `a471f9405a3bc852a1468c7e09e6b0f11c8bc42d39d86c89e464f0b9f2691e37`.
- SARIF SHA-256 `d32260100757d01253e7db53cbc84c98fa3347ad16cd2177aaa5c889b1fde5bf`, 271,014 bytes. [Raw SARIF](evidence/aca-rb05-stripe-645487cb.sarif)

## Changed-file inventory

```text
A	migrations/draft_aca_stripe_financial_authority.sql
M	src/brain/stripeInvoiceBinding.js
M	src/brain/stripeReconciliation.js
A	src/brain/stripeSubscriptionReconciliation.js
M	src/brain/subscriptionOverview.js
M	src/brain/verifiedStripeBinding.js
M	src/routes/stripeWebhook.js
M	test/aca-final-subscription-observation.test.js
A	test/aca-rb05-stripe-financial-closure.test.js
M	test/crd03-stripe-inbox.test.js
M	test/stripe-invoice-binding.test.js
M	test/stripe-reconciliation.test.js
M	test/verified-stripe-binding.test.js
```

The evidence commit adds this receipt and the TAP and SARIF files linked above.
