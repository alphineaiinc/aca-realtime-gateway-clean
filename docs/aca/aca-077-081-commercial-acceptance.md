# ACA-077–081 commercial acceptance criteria
Status: offline specification for owner review; no pricing adoption, customer contract, payment transaction or launch authorization.
## Cost and price gate
Use actual supplier invoices and usage periods, not credits, forecasts or customer charges as expenses. Reconcile currency, tax, credits, fixed subscriptions, metered telephony/STT/TTS/LLM, storage, messaging, payment fees, support and regional carrier costs. Allocate shared services by documented driver; distinguish marginal usage and fully loaded cost. For each approved business tier and region calculate contribution margin = net revenue minus attributable variable cost, and fully loaded margin after allocated fixed cost. Owner must approve target margin, included units, overage, currency, tax treatment, cancellation and refund policy. Missing invoice evidence => HOLD; no invented amounts or price.
## Commercial acceptance matrix
| Gate | Required actual evidence | Existing evidence and disposition |
|---|---|---|
| Metering | Tenant-bound usage, duplicate rejection, correct periods, exact minor-unit arithmetic | PR192 7263761903 synthetic estimate PASS; actual costs HOLD |
| Subscription | Approved price identity, verified event, ordered lifecycle, no ambiguous replay | PR193–198 synthetic evidence; live provider HOLD |
| Entitlement | Deny expired/cancelled/unverified subscription, correct tenant binding | PR194–206 synthetic voice/SIP admission PASS; production HOLD |
| Settlement | Provider-authoritative payment/refund status, immutable tenant/invoice links, idempotency, reconciliation | Actual payment/settlement HOLD; no manual paid marker |
| Onboarding | Authorized identity, number ownership, workflow/KB validation, tenant isolation | Scoped synthetic evidence; hosted acceptance HOLD |
| Demonstration | Verified scoped staging scenario, clear request vs confirmed booking, no fabricated success | Customer-facing demo and browser HOLD |
| Agreements | Owner/counsel-approved terms, privacy, DPA where applicable, scope, pricing, support, limits, cancellation and refund | Prior legal review evidence retained; counsel approval HOLD |
| Support | Monitored mailbox, staffed hours, escalation authority, privacy-safe records and actual operator exercise | ACA083 SOP and offline exercise only |
| Regional release | Carrier, language, currency, tax, privacy and provider eligibility per market | No global availability guarantee; each region requires approval |
## Go/no-go
Owner signs exact release SHA, independent clearance, isolation, protected rollback, privacy and retention, browser acceptance, billing reconciliation, customer pilot, support readiness and approved agreements. No release on missing evidence. Distinguish synthetic payment fixtures from actual settlement. No live transaction, resource activation, customer promise or paid execution authorized by this document. Dates December5 technical, December12 operational, December31 incorporation remain unchanged.
