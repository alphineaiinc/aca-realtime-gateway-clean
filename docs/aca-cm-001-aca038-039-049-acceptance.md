# ACA-CM-001 pricing, booking and staff handoff acceptance

The successor starts at evidence commit `b535e8cc6c5bd12dbc14343035be0ff3cbcb53ee`. Git verified that the previously tested scheduling source `eef07a660949755bb3b4fbe85c9821961568b0f8` is an ancestor. The tested successor source is [`6315877c56a3d1e0e36f5b2980de42df37d261bc`](https://github.com/alphineaiinc/aca-realtime-gateway-clean/commit/6315877c56a3d1e0e36f5b2980de42df37d261bc). This record is a documentation-only successor to that source commit.

## Story evidence

| Story | Behavior on the tested source | Focused evidence | Operational status |
| --- | --- | --- | --- |
| ACA-038 | A configured workflow reads tenant-bound availability and price from the approved endpoint. The voice path speaks a validated price only after receiving an available quote bound to the requested details. | Two independently routed tenants reach their configured endpoints. A mismatched tenant receipt produces no price or availability claim. Invalid currency, numeric amounts, expired quotes and mismatched keys and digests are rejected. | HOLD pending authority and live quote validation. |
| ACA-039 | A priced booking requires a completed price read-back, a final caller affirmation and a matching terminal receipt. A configured staff-only intent or an explicit fallback after an unavailable quote or definitive rejection records a request and queues staff notification through the existing outbox. | The Twilio path discards an interrupted price read-back and books only after a new read-back and affirmation. A wrong-price receipt leaves the outcome uncertain and suppresses handoff. Concurrent confirmations share one execution, and caller-directed retry uses the same payload and key. Embedded PostgreSQL verifies that the actual request and outbox SQL creates one tenant-bound row pair per handoff, including replay after loss of a database acknowledgement. | HOLD pending provider and staff workflow acceptance. |
| ACA-049 | The shared scheduling request and receipt interface handles quotes, booking and the existing ACA025/026 operations. Handoff uses existing request storage and notification delivery. | The receipt adapter rejects cloned quotes, changed details and cross-tenant reuse, and transports no request with a mismatched routing context. | HOLD pending external contract, security and operational validation. |

## Candidate verification

Ran `node --test --test-isolation=none --test-name-pattern='ACA038|ACA039|ACA049' test/voice-routing.test.js` on an isolated export of the tested source using Node.js v24.22.3 and the previously installed locked dependencies. **Five passed, zero failed, zero skipped.** All five changed JavaScript files passed `node --check`, and `git diff --check` passed. The run selected only the new cases. Provider responses, speech and media were synthetic, and persistence used embedded PostgreSQL. No live environment or historical suite was exercised.

## Configuration and receipt contract

New workflow operation names are `quote`, `book` and `handoff`. Workflows without an explicit scheduling operation retain their current request-only path. The default catalog does not opt any tenant into the new operations. Provider traffic still requires the existing operator-controlled `ACA_SCHEDULING_PROVIDER_ENDPOINTS` tenant map. Select only required business fields appropriate for provider transmission. The gateway sends only the configured required fields, and the price lookup for a booking currently uses that same field set. A direct handoff requires no provider endpoint. Fallback from booking requires the separate spoken consent “send to staff.” Recording a request conveys staff review is pending.

The existing HTTPS POST endpoint, body limit, four-second timeout, redirect restriction and tenant/operation/key/digest receipt validation apply to quotes and booking. For a `quote` operation, an HTTP 200 `available` receipt adds a provider-issued `quoteId`, a decimal-string `amount`, a supported uppercase currency code `currency`, and a future integer `expiresAt` in Unix epoch milliseconds. An acknowledged `unavailable` outcome carries no spoken price. A booking quote snapshot includes the original quote request digest and is bound to the tenant, call, workflow version, intent and exact required details.

For a `book` operation, the request includes that quote snapshot. A terminal `booked` receipt must match the quote ID, exact amount string and currency, and supply a booking ID. A terminal `rejected` receipt must bind to the same quote ID and signify that no booking was committed. Only a final caller response can approve a booking, and the Twilio path discards consent following an incomplete playback of the quoted terms. An expired quote before the first mutation offers staff review. Once a mutation outcome is uncertain, the session pins the exact payload and suppresses alternate booking or staff handoff. A caller can explicitly retry even after the quoted validity window so the provider can return a previously committed receipt.

## Unresolved security and operational requirements

- Validate the selected provider's authenticated ingress, tenant enforcement, egress restrictions, data minimization and retention before configuration. HTTPS and bound receipts do not establish the gateway's identity to the provider. No credentials or tenant/provider mapping were created.
- Verify that the provider atomically checks quote expiry, exact price and inventory when committing a booking. It must store mutation idempotency and return the committed receipt across retries and restarts, reject a different payload for the same key, and honor terminal rejection semantics. The gateway retains the uncertain conversation in memory. Cross-call reconciliation and recovery after process loss require provider or staff procedures and remain unverified.
- Verify approved staff recipients, existing worker configuration and delivery, staff review and escalation procedures, and safe tenant-specific rollback before operational acceptance. Tests establish that the request and outbox entry are durable. Live delivery and staff action remain unverified. Disabling the provider endpoint prevents future provider dispatches. Removing the tenant's new workflow operation restores its existing request-only behavior.
- Operational HOLD applies. Original 89 stories plus ACA052, CAP001 CAD 0, frozen candidates, the 2597/2641 historical inventory, 407 baseline passes, 326 broader passes, the separate 396 Codex passes, 23 SARIF artifacts and December 5/12/31 targets remain in place. The five focused cases do not revise those inventories.

## Changed files

| File | Change |
| --- | --- |
| `src/voice/clusterSchemaLoader.js` | Admit and validate the opt-in quote, book and handoff operations. |
| `src/voice/schedulingProvider.js` | Extend the shared provider contract with validated quote snapshots and terminal booking receipt checks. |
| `src/voice/schedulingTurn.js` | Drive authoritative price read-back, booking confirmation, explicit fallback and durable handoff. |
| `src/routes/twilio.js` | Require successful playback of the quoted booking prompt before applying caller affirmation. |
| `test/voice-routing.test.js` | Add five focused synthetic cases through existing fixtures and the actual request/outbox SQL. |
| `docs/aca-cm-001-original-story-acceptance-matrix.md` | Link focused evidence from the existing ACA038, ACA039 and ACA049 rows. |
| `docs/aca-cm-001-aca038-039-049-acceptance.md` | Record the tested candidate, contract, evidence and remaining gates. |

The prior [ACA025/026 evidence](aca-cm-001-aca025-026-acceptance.md), [original story matrix](aca-cm-001-original-story-acceptance-matrix.md), and [ACA-CM-001 mandate](https://github.com/alphineaiinc/aca-realtime-gateway-clean/issues/129) remain the references for inherited scope and safeguards.
