# ACA-CM-001 commercial readiness and default voice compatibility

Starting commit `e95c84937a1061a0eadbee14bd4b5c03319ab261` contains inherited tested voice source `7d7a0c7a7c4ee5e96ba024cdc6c94b9cd949baf4`. Git verified this ancestry. The successor source candidate is [`e4df0b58ce40632d59eebdc9caf18ac8063317c1`](https://github.com/alphineaiinc/aca-realtime-gateway-clean/commit/e4df0b58ce40632d59eebdc9caf18ac8063317c1).

## Original story evidence

| Story | Connected behavior and focused synthetic evidence |
| --- | --- |
| ACA-077 | The verified billing route calculates an exact, tenant-bound USD estimate from configured per-unit rates and verified usage for a UTC month. The test asserts two cost lines, subtotal and total arithmetic, separate tenant totals, month boundary and event-type filtering, and rejection of fractional metering. Provider invoice reconciliation and actual operating expenditure remain HOLD. |
| ACA-078 | Monthly subscription configuration reports `proposed` or `owner_approved` and requires an approval reference for the latter. The route exposes planning terms separately from estimated costs. Tests reject an approved term with missing provenance and verify that invoice generation and direct payment retain their disabled boundaries. No prices or approvals are seeded. Commercial approval and billing activation remain HOLD. |
| ACA-082 | The existing demo router issues an origin-restricted synthetic token to run an offline workflow fixture. The fixture reuses the onboarding workflow catalog and marketplace capability output. Tests prove signature separation from live demo and business tokens, rejection of a caller-supplied tenant, and zero request writes. A public or hosted demonstration remains HOLD. |
| ACA-083 | Authenticated tenant staff can submit a support request through the existing tenant requests interface. The atomic writer links a request to the existing notification outbox. Tests establish idempotency, conflicting replay rejection, tenant isolation and visibility in the existing request view. Recipient delivery, staff procedures and response commitments remain HOLD. |
| ACA-012, ACA-048, ACA-088 | A default-mode frame send callback has its own five-second deadline. A timed-out current owner fails through existing stream cleanup. Tests stall the quoted booking prompt's mark transmission and verify that the late callback and caller affirmation do not dispatch a booking. Matching playback acknowledgements and quoted booking confirmation still use the existing state boundaries. Hosted voice performance remains HOLD. |

## Verification and exact source binding

- On [`92b30d7e2aca8a4e7b75584a99880e718886341a`](https://github.com/alphineaiinc/aca-realtime-gateway-clean/commit/92b30d7e2aca8a4e7b75584a99880e718886341a), an isolated local run passed the ACA082, ACA083 and default WebSocket cases. The ACA077/078 case exposed the existing ledger's PostgreSQL numeric scale. The successor fixes only commercial arithmetic and adds its fractional-ledger assertion. The three passing paths and assertions are unchanged on the successor.
- On exact candidate `e4df0b58ce40632d59eebdc9caf18ac8063317c1`, the focused ACA077/078 case passed. The successful cases were not repeated. The four cases provide the focused evidence for this batch. The earlier billing failure is superseded by the corrected execution.
- Used Node.js v24.22.3, locked dependencies, embedded PostgreSQL, and synthetic tokens, speech and provider fixtures. All seven changed JavaScript files passed `node --check`, and `git diff --check` passed. Existing suites were not rerun.

## Configuration and unresolved gates

- `GET /api/billing/commercial-readiness?month=YYYY-MM` is inactive unless `ACA_COMMERCIAL_READINESS_ENABLED` is true. The verified billing identity and active membership determine tenant scope. `ACA_COMMERCIAL_TERMS_JSON` is an operator-controlled map keyed by tenant ID and UTC month. An optional `costs` object supplies `voiceSecondMicros` and `aiTokenMicros`. An optional `subscription` object supplies `monthlyCents`, `status` and, for owner-approved terms, `approvalRef`. All monetary configuration uses nonnegative integer USD units. Rates, quantities, subtotals and totals are returned as exact decimal strings. Approval references point to owner evidence that operators must verify before labeling terms approved.
- The operating estimate covers the existing verified voice-second and AI-token ledger only. The existing analytics schema has a cost field, but that field and the aggregate ingress limits do not establish reconciled provider expenditure. The route makes no provider calls and changes no spend controls, usage records, immutable invoice pricing or payment state. Telecom and provider invoices, full overhead, approved terms and production grants remain unverified.
- `POST /api/demo/synthetic/token` and `POST /api/demo/synthetic/scenario` are inactive unless `ACA_SYNTHETIC_DEMO_ENABLED` is true. Both require an existing allowed origin and use existing demo route limits. The token derives a separate signing key from the existing demo secret and uses a separate audience and purpose. The scenario accepts no customer data, performs no provisioning and uses no live services.
- `POST /tenant/requests/support` is inactive unless `ACA_SUPPORT_REQUESTS_ENABLED` is true. It accepts a UUIDv4 `requestId` and a short `message` from a verified tenant member with an active workflow. A replay with the same request ID and message uses the existing row. The response confirms a queued request. Existing staff delivery, escalation ownership, least-privilege roles and handling of submitted content require operational approval.
- Default WebSocket frame timeout is a compatibility correction. The opt-in voice model, synthesis and playback watchdog settings retain their prior defaults. Hosted Twilio timeout behavior and commercial workflows remain unverified. All operational HOLD gates remain in force.
- Original89 plus ACA052, **R21 P49 H19 U0**, CAP001 CAD0, frozen candidates, separate 407/326/396/5/5/5 execution inventories, 23 SARIF artifacts, historical 2597/2641 and December 5/12/31 targets retain their existing scope.

## Changed files

| File | Change |
| --- | --- |
| `src/analytics/commercialReadiness.js` | Read trusted terms and calculate exact tenant estimates from verified usage. |
| `src/routes/billing.js` | Expose authenticated, read-only operating cost and subscription terms. |
| `src/routes/demo.js` | Add isolated token and synthetic workflow preview paths. |
| `src/routes/tenant.js` | Queue support through the existing tenant request and outbox store. |
| `src/routes/twilio.js` | Apply per-frame timeout in default mode while preserving speech ownership. |
| `test/commercial-readiness.test.js` | Add billing, pricing, demo security and support persistence coverage. |
| `test/voice-routing.test.js` | Reproduce the default-mode stalled callback on a quoted booking prompt. |
| `docs/aca-cm-001-original-story-acceptance-matrix.md` | Link the existing story rows and the voice compatibility follow-up. |
| `docs/aca-cm-001-commercial-readiness-acceptance.md` | Preserve results, inventory and unresolved gates. |
