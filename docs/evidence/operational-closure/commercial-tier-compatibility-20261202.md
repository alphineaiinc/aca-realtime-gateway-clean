# ACA077/078 — unapproved tier economics and compatibility receipt
Date 2026-12-02. Exact parent 7ffb933c3cefa2bf49878918d6596490b522938e.
Documentation only. No pricing adoption or runtime changes.

## Illustrative CAD scenario (not actual billing)
Full allowance, hypothetical delivery CAD0.15/min, payment fee 4%, reseller commission 10%, target contribution margin 40%. Other direct tenant expense CAD10/10/20/50. All fees modeled on gross pre-tax revenue; actual eligible collected revenue, refunds, disputes and tax treatment require approved terms.
| Tier | Price | Minutes | Direct contribution | Reseller contribution | Minimum price at target | Maximum minutes at target |
|---|---:|---:|---:|---:|---:|---:|
| Starter | 99 | 200 | 55.04 | 45.14 | 86.96 | 236 |
| Growth | 199 | 400 | 121.04 | 101.14 | 152.18 | 543 |
| Business | 399 | 900 | 228.04 | 188.14 | 336.96 | 1090 |
| Enterprise | 999 | 2000 | 609.04 | 509.14 | 760.87 | 2730 |

Price floor = round up to cent((minutes*cost + tenant expense)/(1-payment fee-commission-target margin)); minute allowance = floor((price*(1-payment fee-commission-target margin)-tenant expense)/cost). Minimum incremental overage CAD0.33/min; hypothetical 0.35 standard route only. If denominator nonpositive, infeasible. No universal international allowance. Route floors from prior public one-leg outbound examples (assumed FX 1.40): South Africa qualifying local origin 0.16, Nigeria 0.72, Kenya 1.20, Ghana 1.62, Rwanda 1.69 CAD/min; exclude additional call legs, AI, rental, tax and support. Not account quotes or admission evidence.

Private nine-sheet workbook ACA077-078-commercial-model-v2.xlsx extends seven original sheets with Tier economics and Growth funding, formula inspection returned zero matching errors. Three 12-month scenarios use 5/10/25 gross additions per month, 3% monthly churn, 95% current-month collections (remainder next month), no bad debt, full allowance usage, illustrative tax reserve, differentiated tier mixes and reseller shares. Growth acquisition cash replaces steady-state replacement allowance, avoiding double count. Private company overhead, workbook and funding results intentionally not published. Actual invoices, salaries, exchange rates, statutory taxes and CAC not verified.

## Exact source compatibility
Previously inspected immutable period pricing migration blob 53378a7c5f18b0a0589baa599746a21ae18620cb and trusted usage metering ab01b27c59b2ba185b17ab53934551a96c4b6e9d are reusable foundations. Current inspection:
- src/brain/subscriptionOverview.js 7d9d305fe87229ff14525944eb56479bae0c7ce0: observations only, authoritativeCurrentState false, entitlementsGranted false.
- src/brain/stripeSubscriptionReconciliation.js 50298c2547d783ffdb700c016e321121848cf0ae: signed-event observation, no entitlement grants.
- src/routes/billing.js 8b50b24d5a239a2f7220c494e2a1d6fd0ec5632f: generation 503, payment marking 410, USD ledger.
- migrations/017_invoice_periods.sql 3f210128dfaed0c377a9d43f8f7652b3e03f39cb: tenant/period uniqueness.
- src/brain/stripeInvoiceBinding.js 83e6530da0b1979d6a51b34fb7ecff8e1beb3db1: currency must equal usd and amount_usd exact cents.
CAD activation incompatible. No reinterpretation of USD ledger. Subscription authority, immutable currency/tier/allowance/overage terms, trusted usage aggregation and idempotent invoice/settlement, route-specific admission and concurrent reservation, explicit rounding, late usage/refund/reconciliation and reseller eligible collected revenue rules require implementation and tests before activation; not established by this review. No claim of repository-wide absence beyond inspected components.

## Governance
R81 P2 H6 U0, 81/89 restricted 91.01%, historical 85.67%, 242 historical passing executions, 10 separate acoustic evaluations, all89 operational HOLD. Owner Windows Whisper Base multilingual CPU load PASS; independent checksum and further ACA086 acoustic tests deferred; RB10 Windows custody deferred, BitLocker OFF retained. Formal Neon support pending; RB08/RB09/RB10/RB12 HOLD. Original89, frozen candidates, Dec5/12/20/31, CAP001 CAD0 incremental spend, DA/Stage2 separation. No billing checks, purchase, credential, adoption, activation, merge, deployment or dispatch. No source or workflow changes. Workflow inventories at parent and main matched previously reviewed blob identities; new branch outside push allowlists, no PR/issue/create trigger, skip ci defense in depth.
