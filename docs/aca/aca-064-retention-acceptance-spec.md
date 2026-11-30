# ACA-064/065 retention and privacy acceptance specification
Status: proposed owner/counsel approval only. Not an adopted policy, legal opinion or deletion authorization. CAP-001 CAD0. Frozen PR206 and PR215 remain unchanged.
## Proposed retention schedule
All periods below are candidate maximums, subject to lawful purpose, contractual obligations, jurisdiction, and approved legal holds. Until approval do not activate collection or automated deletion.
| Record | Purpose | Proposed maximum | Required enforcement |
|---|---|---|---|
| Voice audio and raw transcript | Real-time processing only | No durable recording by default; discard temporary buffers when session ends | Verify provider logging/recording controls and abnormal disconnect cleanup |
| WhatsApp pending text and reply bodies | Workflow completion | 7 days after terminal state; abandoned pending content 7 days from receipt | Expire content without replaying or deleting necessary deduplication identity |
| Conversation slots, confirmation code | Request intake | Code invalid after 10 minutes; clear code on consume/expiry; abandoned slots 7 days | Atomic expiry, exact owner scope; no automatic request creation |
| Confirmed customer request and owner link | Fulfill service request | 90 days after closure, subject to approved business necessity | Delete or anonymize dependent records in FK-safe order |
| Delivery/reminder/escalation records | Reconciliation/support | 90 days after closure; unresolved cases reviewed every 30 days | Preserve minimal state; never automatically retry ambiguous sends |
| Replay identity | Duplicate protection | Proposed 90 days; provider replay horizon must be verified before reduction | Retain minimal opaque identity, no message body; reject stale messages |
| Customer KB | Contracted business knowledge | Contract duration plus 30 days after termination | Tenant-scoped deletion, vector and cache removal |
| Operational security logs | Incident diagnosis | 30 days where supported; provider-specific actual limits recorded separately | Redact identifiers and secrets; no transcripts |
| Billing/tax records | Accounting obligations | Jurisdiction-specific statutory schedule; no arbitrary deletion | Segregate financial records, restrict access, retain required evidence |
| Backups | Recovery | Proposed 30 days rolling, subject to provider capability | Expire snapshots; apply deletion ledger before restored data becomes accessible |
| Support records | Case resolution | 90 days after closure unless documented lawful exception | Minimal ticket metadata; restricted access |
## Enforcement contract
Use UTC authoritative timestamps, explicit terminal states, bounded tenant-scoped batches, transaction rollback, separate least-privilege deletion identity and auditable count-only results. Missing/ambiguous timestamps or legal-hold status must deny deletion and escalate. No cross-tenant cascades or raw-content logs. Preserve financial obligations and replay invariants. Legal holds require documented owner/counsel authority, reason, scope, expiry/review date; prevent routine purge only for necessary records. On release resume approved policy. Restore must reapply tombstones before access. Do not collect or expose content solely for auditing deletion.
## Data rights and recording
Verify requester identity and tenant authority; log opaque request reference, scope, deadlines set by applicable law, review and disposition. Route access/correction/deletion/export objections through owner/counsel. Do not disclose another tenant's records or promise unconditional deletion. Voice notice before media connection and consent where required; no inference of consent from call continuation without approved legal basis. WhatsApp notice and opt-in/withdrawal must be approved separately. Supplier processing, cross-border transfers, recording and Nigeria/Canada/other applicable jurisdictions require counsel mapping; no jurisdictional compliance assertion.
## Acceptance checklist
1. Counsel and owner approve purposes, lawful basis, region-specific schedules, notices, vendor terms and deletion exceptions.
2. Map actual schema fields, provider copies, caches and backup retention to each class; confirm actual supplier limits.
3. On successor candidate only, exercise synthetic aged/fresh rows, same-tenant and wrong-tenant records, legal holds, FK ordering, interrupted transaction, idempotent retry, expired codes, stale replay, restore/tombstone enforcement and audit redaction. Verify exact-head regression and independent clearance.
4. Require explicit staging authorization, bounded rollback and operational evidence before enabling policy. Never run purge against production during offline acceptance.
HOLD: legal adoption, actual schema mapping and purge implementation, vendor verification and operational acceptance. Existing notice and synthetic restore evidence retained; no new tests claimed.
