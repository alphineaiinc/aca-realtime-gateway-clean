# ACA-CM-001 durable scheduling recovery acceptance

The successor starts at evidence commit `6c99b543f003028de8ccab9f456dbe850d5a3cac`. Git verified that tested scheduling source `6315877c56a3d1e0e36f5b2980de42df37d261bc` is an ancestor. The tested recovery source is [`a59647999833232c6351f693e66a2ae868577b53`](https://github.com/alphineaiinc/aca-realtime-gateway-clean/commit/a59647999833232c6351f693e66a2ae868577b53). This record adds documentation after the tested source.

## Original story evidence

| Story | Behavior on the tested candidate | Evidence and disposition |
| --- | --- | --- |
| ACA-040 | A caller can explicitly request staff review for an uncertain change. Verified tenant staff can request the same review after call or process loss. The existing request and notification outbox receive one review-only entry with the transaction ID and provider correlation reference. | Embedded PostgreSQL verified atomic linking, replay and review-only instructions. Normal staff requests for a call with an uncertain provider mutation are blocked. Operational HOLD pending verified staff access, notification delivery and review procedures. |
| ACA-053 | Reserve a mutation durably before sending it. Keep the exact original request, digest, idempotency key, provider binding and validated terminal receipt. Reconcile via read-only provider lookup after loss. | Closed and reopened disk-backed PostgreSQL and rebuilt the service without session state. Reconciled lost acknowledgements for booking, cancellation and rescheduling while each original mutation was sent once. Concurrent, altered and cross-tenant attempts could not produce a duplicate. Operational HOLD pending provider contract validation. |
| ACA-066 | Provider or database failures cannot produce a success claim. A lost reservation acknowledgement blocks mutation dispatch. A lost receipt write requires a later durable terminal result. Missing, malformed or mismatched provider results leave the state unresolved. | Synthetic outages, acknowledgement loss, nonterminal and mismatched receipts, a changed endpoint, and verified-business route isolation passed. Operational HOLD pending hosted fault and database recovery checks. |

## Verification on the tested source

Ran `node --test --test-isolation=none test/scheduling-recovery.test.js` in an isolated source export under Node.js v24.22.3 with the previously installed locked dependencies. **Five passed, zero failed, zero skipped.** All six changed JavaScript files passed `node --check`. `git diff --check` passed. The restart test closes and reopens a disk-backed embedded PostgreSQL instance and rebuilds the recovery service without its original session. Provider outcomes, staff authentication fixtures and database failures were synthetic. The existing 407 baseline, 326 broader, 396 Codex and five scheduling checks retain their separate inventories. This batch did not rerun them.

## Runtime behavior and provider contract

Recovery defaults to inactive. The candidate adds a draft migration and an `ACA_SCHEDULING_RECOVERY_ENABLED` gate. With the gate active, a caller-confirmed booking, cancellation or rescheduling operation obtains one durable reservation for its tenant, call and operation. The first acknowledged database commit entitles the gateway to make a single provider mutation. Only one unresolved mutation is allowed per call. A later explicit action may reconcile the original transaction or, when no mutation is unresolved, request a different operation. Ordinary request-only persistence shares the same call lock and cannot queue a contradictory request for that call.

The recovery adapter uses the existing tenant-pinned HTTPS endpoint, response size limit, four-second provider timeout and receipt validation. A read-only lookup posts `operation: "reconcile"`, `mutationOperation`, `tenantId`, `requestHash` and `idempotencyKey`. It sends no original scheduling details. The provider must treat this operation as a lookup with zero mutation side effects and return the original terminal receipt, naming the original mutation operation. The endpoint binding must match the original reservation. A rejected receipt must be definitive and fenced against later execution for the same key. Missing, queued or unknown outcomes do not clear the reservation. The gateway never reissues the mutation during reconciliation.

Verified business members can list tenant transactions at `GET /tenant/scheduling-transactions` and use `POST /tenant/scheduling-transactions/:id/reconcile` or `POST /tenant/scheduling-transactions/:id/escalate`. A caller with an uncertain mutation can say “yes” to check its outcome or “send to staff” to request review. Escalation tries a lookup and queues review if the outcome remains uncertain. The review instructs staff to verify the previous outcome and avoid repeating the mutation. The existing tenant request view exposes the review entry. The existing worker remains responsible for delivery. A queued review conveys no provider or staff acknowledgement.

## Unresolved security and operational requirements

- Verify the provider's authenticated gateway ingress, tenant isolation, idempotency retention, immutable receipts and read-only reconciliation implementation. The provider reference is a correlation value, not an authorization credential. Approve endpoint rotation and old-transaction recovery procedures.
- Review and approve the draft schema, runtime database grants and bounds, concurrent behavior under hosted PostgreSQL, backup recovery, and retention and access controls for stored payloads and receipts. Test against hosted provider and database fault scenarios before activation.
- Verify approved staff membership and least-privilege access, successful delivery to verified recipients, and manual provider review procedures. The staff list is bounded to 100 results per request. Cross-call identity or duplicate detection for a newly submitted business transaction is outside this candidate. The journal handles the original tenant/call/operation transaction after process loss.
- Keep the gate active for unresolved reservations if stopping provider traffic. Disable the affected provider endpoints and coordinate with staff before any rollback that would restore the session-only behavior. Drain in-flight calls before any change of mode. No live migration, credentials, provider activation or deployment took place.
- Operational HOLD remains in force. Original 89 stories plus ACA052, CAP001 CAD 0, frozen candidates, 23 SARIF artifacts, the historical 2597/2641 inventory and December 5/12/31 targets remain in place.

## Changed files

| File | Change |
| --- | --- |
| `migrations/draft_aca_scheduling_recovery.sql` | Add the tenant-bound journal, unresolved-call constraint and review link. |
| `src/voice/schedulingRecovery.js` | Reserve mutations, reconcile durable outcomes, guard request-only writes and queue review. |
| `src/voice/schedulingProvider.js` | Extend the existing adapter with endpoint binding, read-only lookup and validated receipt fields. |
| `src/voice/schedulingTurn.js` | Connect confirmed mutations, explicit reconciliation and review-only caller escalation. |
| `src/voice/confirmedRequestStore.js` | Share the existing atomic request/outbox writer and guard ordinary requests when recovery is active. |
| `src/routes/tenant.js` | Expose recovery to verified tenant staff without exposing original payloads. |
| `test/scheduling-recovery.test.js` | Cover restart, isolation, duplicate prevention, failures and escalation using synthetic fixtures. |
| `docs/aca-cm-001-original-story-acceptance-matrix.md` | Link new evidence for ACA040, ACA053 and ACA066. |
| `docs/aca-cm-001-durable-scheduling-acceptance.md` | Record tested evidence, provider contract and release gates. |

Inherited records are the [original story matrix](aca-cm-001-original-story-acceptance-matrix.md), [ACA025/026 evidence](aca-cm-001-aca025-026-acceptance.md), [ACA038/039/049 evidence](aca-cm-001-aca038-039-049-acceptance.md) and [ACA-CM-001 mandate](https://github.com/alphineaiinc/aca-realtime-gateway-clean/issues/129).
