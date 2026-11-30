# ACA-CM-001 pilot configuration and operational integration readiness

Git verified that inherited tested runtime `e4df0b58ce40632d59eebdc9caf18ac8063317c1` is an ancestor of starting commit `8e6d90afca98ac1bb5695c3716301b4ae36947a4`. The successor candidate is [`c49a3a22ff4093ff730ec746a86c5c07c680a012`](https://github.com/alphineaiinc/aca-realtime-gateway-clean/commit/c49a3a22ff4093ff730ec746a86c5c07c680a012). Its connected runtime was introduced in `b6f7e6acd3b47dcf9e75ea1405b35f9ac192f37d`.

## Original story evidence

| Story | Implemented behavior and synthetic evidence |
| --- | --- |
| ACA-036 | Verified business members can discover their own embedded knowledge entry IDs, read readiness and submit complete tenant requirements with an expected revision. Missing requirements, invalid language, mismatched membership, caller-supplied tenant ownership and another tenant's knowledge were rejected. Actual pilot discovery and owner agreement remain HOLD. |
| ACA-037 | The proposal validates workflow and version, each intent's exact required fields and tenant-owned knowledge references. Owner-authorized verification checks the prepared workflow, business name, region, language and active verified escalation recipient. Immutable revision and verification records preserve history. A new revision does not inherit verification. Drift in reviewed data invalidates current verification. Hosted configuration and pilot acceptance remain HOLD. |
| ACA-050 | The existing scheduling adapter describes required provider operations, including the quote needed for booking. Readiness reuses endpoint validation and the recovery store's prerequisite check. The adapter and durable mutation reservation require a separate owner-authorized revision/digest, the verified endpoint binding and applicable recovery configuration. The synthetic case allowed one injected quote only after the requirements were met, then refused an unauthorized mutation before reserving or dispatching. No actual provider connection was made. Live operational integration remains HOLD. |

## Verification

- At [`4b7472e642999f5fb2aba5f06af36acc65af4728`](https://github.com/alphineaiinc/aca-realtime-gateway-clean/commit/4b7472e642999f5fb2aba5f06af36acc65af4728), ACA036, ACA037 and the ACA050 offline prerequisite case passed. The fourth case exhausted the existing per-IP fixture budget.
- At exact candidate `c49a3a22ff4093ff730ec746a86c5c07c680a012`, the fourth case passed using its own preparation and isolated synthetic ingress addresses. Runtime source and the first three assertions are identical. The three passing cases were retained without rerun. Four focused passes support this batch.
- Ran `node --test --test-isolation=none test/pilot-readiness.test.js` on the earlier SHA and the same command with `--test-name-pattern='gates the existing adapter'` on the final candidate. Used Node.js v24.22.3, locked dependencies, embedded PostgreSQL and injected provider responses. Changed JavaScript files passed syntax checks. Git whitespace checks passed. No historical suites or live calls were exercised.

## Configuration boundaries

The verified tenant dashboard-compatible HTTP interface uses `GET /tenant/pilot/readiness`, `GET /tenant/pilot/readiness/knowledge`, `POST /tenant/pilot/readiness` and `POST /tenant/pilot/readiness/verify`. Knowledge discovery returns up to 100 recent embedded entry IDs. Proposals use the current `expectedRevision` and explicitly supply business name, region, canonical language, requirements, workflow ID/version, required fields by intent, selected knowledge IDs, an escalation policy reference, provider operations and a durable recovery requirement. The owner verification call additionally requires the existing provisioning authority and an approval reference for the exact revision and requirements digest. The draft tables reject changes to existing revision and verification records.

The service distinguishes `missing`, `proposed` and `verified` configuration from `operationalAcceptance: "hold"`. Verification does not provision a tenant, publish a workflow, upload knowledge, notify staff or connect to a provider. A prepared inactive workflow can be verified. The existing live routing and provider controls continue to apply separately.

`ACA_PILOT_READINESS_ENABLED` defaults to inactive. When enabled, the connection gate covers explicitly enrolled tenants in `ACA_PILOT_MANAGED_TENANTS` and tenants with saved pilot revisions. A proposal never supplies a network address. Operators maintain the planning-only `ACA_PILOT_PROPOSED_SCHEDULING_ENDPOINTS` map. The verified binding must match the independently configured existing scheduling endpoint. A separate `ACA_PILOT_CONNECTION_AUTHORIZATIONS` entry must match the tenant, current revision and verification digest and carry a distinct release authorization reference. The pilot APIs cannot set this authorization. Mutating workflows also require the existing recovery capability to be enabled before any provider connection. Outbound reconciliation is subject to the same gate.

## Remaining gates

Actual owner authorization, pilot identity and requirements, knowledge accuracy and full live retrieval coverage, staff notification and escalation, provider account authentication and capabilities, read-only reconciliation, hosted schema grants, egress policy and provider operation remain unverified. The recovery check proves table presence, while the knowledge check establishes selected entry ownership, embedding presence and content stability. Existing state and provider gates must be approved separately. Drain or review uncertain scheduling transactions before enrollment or configuration changes. Disable the affected provider endpoint before any rollback that disables the pilot guard.

Original89 plus ACA052, **R25 P49 H15 U0**, CAP001 CAD0, frozen candidates, separate **407/326/396/5/5/5/4** execution inventories, 23 SARIF artifacts, historical 2597/2641 and December 5/12/31 targets retain their existing scope. Operational HOLD remains. No live onboarding, credential creation, provider activation, merge or deployment took place.

## Changed files

| File | Change |
| --- | --- |
| `migrations/draft_aca_pilot_readiness.sql` | Add immutable tenant-bound revisions and owner verifications. |
| `src/security/pilotReadiness.js` | Validate requirements, bind verification to configuration facts, detect drift and enforce release authorization. |
| `src/routes/tenant.js` | Connect proposal, knowledge discovery, status and owner verification to existing tenant authentication. |
| `src/voice/schedulingProvider.js` | Reuse endpoint and operation validation and gate outbound dispatch and reconciliation. |
| `src/voice/schedulingRecovery.js` | Check recovery prerequisites and refuse unauthorized mutation reservations. |
| `test/pilot-readiness.test.js` | Add four focused cases with synthetic tenant, database and provider fixtures. |
| `docs/aca-cm-001-original-story-acceptance-matrix.md` | Link ACA036, ACA037 and ACA050 to this record. |
| `docs/aca-cm-001-pilot-readiness-acceptance.md` | Record evidence, changed files, exact source bindings and remaining gates. |
