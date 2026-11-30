# ACA-CM-001 scheduling acceptance evidence

## Candidate and scope

- Mandate and existing source inspection: [GitHub issue #129](https://github.com/alphineaiinc/aca-realtime-gateway-clean/issues/129) and [2026-11-23 source inventory](https://github.com/alphineaiinc/aca-realtime-gateway-clean/blob/aca-audit-launch-plan-20261123/docs/aca-product-completion-audit-2026-11-23.md).
- Starting SHA: `1559e7e077a0a38b3fe7efba506e0e9257d91adf`.
- Tested source candidate: [`eef07a660949755bb3b4fbe85c9821961568b0f8`](https://github.com/alphineaiinc/aca-realtime-gateway-clean/commit/eef07a660949755bb3b4fbe85c9821961568b0f8). Implementation commit `78209262ea4a2c21449369676d0d95f9b87b236f` and configured-only loading commit `eef07a660949755bb3b4fbe85c9821961568b0f8`.
- Protected evidence references, frozen candidates and existing inventories remain in the [original 89-story matrix](aca-cm-001-original-story-acceptance-matrix.md). ACA052 remains in the existing scope. CAP001 remains CAD 0. Targets are December 5, 12 and 31, 2026. Operational HOLD remains in force for both stories.

## Story evidence

| Story | Candidate behavior | Synthetic evidence | Operational disposition |
| --- | --- | --- | --- |
| ACA-025 | The verified tenant and its workflow choose the availability provider and the details sent. A final caller confirmation triggers the check. The voice response uses the acknowledged availability outcome. | The Twilio stream harness resolves two tenants to different endpoints, sends no request on interim affirmation, and speaks the acknowledged available and unavailable outcomes. The available response explicitly says no booking was made. | HOLD. Live provider, data and tenant policy remain unverified. |
| ACA-026 | Cancellation and rescheduling run only for the configured workflow operation with a confirmed booking reference and the required replacement details. A matching terminal provider receipt is required before the caller hears that a change succeeded. | The real controller collects missing data, honors a declined prompt, rejects unverified and cross-tenant request contexts, and exercises cancellation and rescheduling against synthetic receipts. | HOLD. Provider-side authorization, reconciliation and real booking changes remain unverified. |
| ACA-053 | Existing request persistence and outbox behavior stay on the original path. Scheduling uses a bounded call, a pinned payload for uncertain changes and one provider call for concurrent confirmations. A caller can explicitly retry the same request. | The synthetic provider loses a response after applying a change. Explicit retry uses the identical payload and key. Additional coverage rejects queued and conflicting responses, outages, timeouts, malformed or oversized receipts, mismatched bindings and the wrong terminal outcome. | Existing ACA-053 acceptance classification retained. |

## Verification on the source candidate

- Ran `npm ci --ignore-scripts --no-audit --no-fund` in an isolated export with a writable npm cache, then `npm test` under Node.js v24.22.3. The suite reported **396 passed, 0 failed, 6 skipped** out of 402. The three scheduling cases are included in that count. The six skips require opt-in PostgreSQL environments for onboarding or rate limits.
- `node --check` passed for all six changed JavaScript files. `git diff --check` passed.
- An earlier dependency-incomplete run was diagnostic only. The clean run on the first source commit exposed a callback harness incompatibility with eager scheduling loading. The second source commit limits loading to configured scheduling turns. The final suite includes the existing callback and request notification tests. The historical 407 baseline, 326 broader passes with overlap, 23 SARIF and 2597/2641 inventories retain their original scope and counting.
- The tests used synthetic scheduling, transcription and voice playback. Overall completion and operational acceptance are not established by this batch. This evidence commit adds documentation only. Functional results are bound to the tested source SHA above.

## Provider contract and inactive defaults

The existing tenant-to-workflow association selects a workflow schema. An intent may declare `scheduling.operation` as `availability`, `cancel`, or `reschedule`. Every required field must be included in the confirmation fields. A mutation requires `scheduling.reference_slot` to name a required string slot. Rescheduling also requires a date or time slot. The existing workflow definition supplies the questions. Only required fields are forwarded.

The runtime accepts an operator-controlled `ACA_SCHEDULING_PROVIDER_ENDPOINTS` JSON map from verified tenant IDs to HTTPS endpoints. An absent tenant entry leaves that tenant's scheduling inactive. The conversation and workflow schema cannot supply a destination URL. HTTPS requests reject redirects and time out after four seconds. The runtime sends the tenant ID, call ID, workflow ID and version, operation, intent and required details. Mutations also send the name of the reference field. The JSON body and idempotency header carry a stable key. The body also carries the SHA-256 request digest.

The authority returns HTTP 200 with a JSON receipt containing `tenantId`, `operation`, `idempotencyKey`, `requestHash`, `receiptId` and `status`. Availability accepts `available` and `unavailable`. Cancellation accepts `cancelled` and `rejected`. Rescheduling accepts `rescheduled` and `rejected`. Success requires matching tenant, operation, key and digest, plus a nonempty receipt ID. The gateway speaks fixed outcome messages and discards provider error bodies and free-form status text.

Before any operational approval, the provider must enforce trusted gateway access, independently authorize the booking change within the named tenant, interpret or reject ambiguous requested dates and times, and perform rescheduling atomically against authoritative availability. A caller-supplied booking reference identifies the booking and does not establish permission. The provider must persist mutation idempotency across retries and process restarts, replay the committed receipt for the same key and digest, and reject key reuse with a different digest without applying another change. The gateway uses one mutation key per tenant, call and operation. These provider requirements were exercised only through synthetic behavior. No tenant mapping or live provider has been activated. Disabling a tenant's endpoint mapping prevents subsequent scheduling dispatch for that tenant.

## Changed files

| File | Change |
| --- | --- |
| `src/routes/twilio.js` | Dispatch final scheduling confirmations and deliver the complete read-back and outcome to TTS. |
| `src/voice/clusterSchemaLoader.js` | Validate opt-in scheduling operations and their required fields. |
| `src/voice/schedulingProvider.js` | Bind request, transport, deadline, idempotency key and authority receipt to the verified tenant. |
| `src/voice/schedulingTurn.js` | Collect details, confirm the action, coalesce concurrent requests and speak the receipt-backed result. |
| `src/voice/sessionController.js` | Invoke scheduling through the existing workflow state and preserve the request-only path. |
| `test/voice-routing.test.js` | Extend existing fixtures with three focused synthetic provider cases. |
| `docs/aca-cm-001-aca025-026-acceptance.md` | Record this contract, candidate and acceptance evidence. |
| `docs/aca-cm-001-original-story-acceptance-matrix.md` | Link this evidence from the two existing story rows. |
