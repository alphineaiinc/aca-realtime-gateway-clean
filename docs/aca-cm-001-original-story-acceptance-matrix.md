# ACA-CM-001 original story acceptance matrix

Baseline register eca309c3217b86fe2bd640cfa4800c36a4240b71; owner scope receipt 7178873594. ACA052 approved extension retained within existing story, not an extra denominator. Evidence candidate eeda7e77d4c7610ccb2ad920199fcf6f19dd8937, PR223 receipt 7266264225; master 7201588594; Windows 7209560682. R = restricted focused supporting evidence, P = provisional grouped evidence association requiring individual verification, H = outstanding or no demonstrated acceptance, U = unclassified. None implies full technical or operational acceptance. No individual full closure established by retrieved receipts; certified actual completion percentage indeterminate. Evidence classification counts {"R":37,"P":42,"H":10,"U":0}. Operational HOLD retained. 407 baseline passes, 326 broader passes with overlap, 23 SARIF, historical 2597/2641 separate. CAP001 CAD0, frozen candidates, Dec5/12/31, no activation or merge. Documentation-only commit does not transfer tested SHA evidence.

| Story | Original requirement | Technical evidence | Operational acceptance | Reference / limitation |
|---|---|---|---|---|
| ACA-001 | Audit the complete current repository. | P | HOLD / not established | Static repository inventory in docs/aca-product-completion-audit-2026-11-23.md (aca-audit-launch-plan-20261123); full audit explicitly unfinished |
| ACA-002 | Verify GitHub, Render deployment, and runtime configuration. | P | HOLD / not established | Master 7201588594 / PR223 grouped evidence; individual criteria unverified |
| ACA-003 | Audit infrastructure dependencies and unnecessary services. | P | HOLD / not established | Same audit documents infrastructure and database inventory; unnecessary-service disposition not established |
| ACA-004 | Establish baseline smoke tests and reproducible test calls. | P | HOLD / not established | Master 7201588594 / PR223 grouped evidence; individual criteria unverified |
| ACA-005 | Document the current application architecture. | P | HOLD / not established | Same audit documents source/component architecture; completeness not established |
| ACA-006 | Fix premature dispatch. | P | HOLD / not established | Master 7201588594 / PR223 grouped evidence; individual criteria unverified |
| ACA-007 | Verify transcript buffering. | P | HOLD / not established | Master 7201588594 / PR223 grouped evidence; individual criteria unverified |
| ACA-008 | Improve end-of-turn and silence detection. | P | HOLD / not established | Master 7201588594 / PR223 grouped evidence; individual criteria unverified |
| ACA-009 | Verify caller interruption/barge-in. | P | HOLD / not established | Master 7201588594 / PR223 grouped evidence; individual criteria unverified |
| ACA-010 | Verify playback locks. | P | HOLD / not established | Master 7201588594 / PR223 grouped evidence; individual criteria unverified |
| ACA-011 | Prevent duplicate dispatch and overlapping events. | P | HOLD / not established | Master 7201588594 / PR223 grouped evidence; individual criteria unverified |
| ACA-012 | Measure and optimize conversation latency. | R | HOLD / not established | Open or not evidenced in retrieved receipts. [Focused voice efficiency evidence](aca-cm-001-voice-efficiency-acceptance.md#original-story-evidence). [Commercial readiness and voice follow-up evidence](aca-cm-001-commercial-readiness-acceptance.md#original-story-evidence) |
| ACA-013 | Verify dynamic required-slot schemas. | P | HOLD / not established | Master 7201588594 / PR223 grouped evidence; individual criteria unverified |
| ACA-014 | Normalize slot names and aliases. | P | HOLD / not established | Master 7201588594 / PR223 grouped evidence; individual criteria unverified |
| ACA-015 | Fix phone-number accumulation edge cases. | R | HOLD / not established | callback/AC14 46332945706 |
| ACA-016 | Prevent repeated questions. | P | HOLD / not established | Master 7201588594 / PR223 grouped evidence; individual criteria unverified |
| ACA-017 | Support caller corrections. | R | HOLD / not established | PR223 7266264225 |
| ACA-018 | Validate dates, times, and time zones. | P | HOLD / not established | Master 7201588594 / PR223 grouped evidence; individual criteria unverified |
| ACA-019 | Verify workflow state transitions. | R | HOLD / not established | PR223 7266264225 |
| ACA-020 | Implement clarification and recovery behavior. | P | HOLD / not established | Master 7201588594 / PR223 grouped evidence; individual criteria unverified |
| ACA-021 | Verify confirmation summaries. | P | HOLD / not established | Master 7201588594 / PR223 grouped evidence; individual criteria unverified |
| ACA-022 | Support yes/no/corrections during confirmation. | P | HOLD / not established | Master 7201588594 / PR223 grouped evidence; individual criteria unverified |
| ACA-023 | Verify booking and request persistence. | R | HOLD / not established | Historical focused assertions inspected at eeda7e77; see individual49 reconciliation; successor and hosted acceptance HOLD |
| ACA-024 | Prevent duplicate transactions. | R | HOLD / not established | Historical focused assertions inspected at eeda7e77; see individual49 reconciliation; successor and hosted acceptance HOLD |
| ACA-025 | Integrate authoritative availability checking where needed. | R | HOLD / not established | Restricted focused source and published synthetic evidence; independent execution and operational acceptance not established. [Focused synthetic candidate evidence](aca-cm-001-aca025-026-acceptance.md#story-evidence) |
| ACA-026 | Support cancellation and rescheduling where configured. | R | HOLD / not established | Restricted focused source and published synthetic evidence; independent execution and operational acceptance not established. [Focused synthetic candidate evidence](aca-cm-001-aca025-026-acceptance.md#story-evidence) |
| ACA-027 | Implement customer/business notifications. | P | HOLD / not established | Master 7201588594 / PR223 grouped evidence; individual criteria unverified |
| ACA-028 | Verify successful completion state. | P | HOLD / not established | Master 7201588594 / PR223 grouped evidence; individual criteria unverified |
| ACA-029 | Repair tenant resolution. | R | HOLD / not established | Historical focused assertions inspected at eeda7e77; see individual49 reconciliation; successor and hosted acceptance HOLD |
| ACA-030 | Remove reliance on the clinic testing fallback. | R | HOLD / not established | Historical focused assertions inspected at eeda7e77; see individual49 reconciliation; successor and hosted acceptance HOLD |
| ACA-031 | Enforce tenant data isolation. | P | HOLD / not established | Master 7201588594 / PR223 grouped evidence; individual criteria unverified |
| ACA-032 | Audit existing business cluster schemas. | R | HOLD / not established | PR223 7266264225 |
| ACA-033 | Build tenant-specific configuration loading. | P | HOLD / not established | Master 7201588594 / PR223 grouped evidence; individual criteria unverified |
| ACA-034 | Handle unknown tenants safely. | R | HOLD / not established | Historical focused assertions inspected at eeda7e77; see individual49 reconciliation; successor and hosted acceptance HOLD |
| ACA-035 | Validate business configurations. | P | HOLD / not established | Master 7201588594 / PR223 grouped evidence; individual criteria unverified |
| ACA-036 | Collect pilot business requirements. | R | HOLD / not established | Restricted synthetic configuration evidence; actual pilot requirements, hosted configuration and live connection remain HOLD. [Focused pilot readiness evidence](aca-cm-001-pilot-readiness-acceptance.md#original-story-evidence) |
| ACA-037 | Configure the pilot's knowledge and workflows. | R | HOLD / not established | Restricted synthetic configuration evidence; actual pilot requirements, hosted configuration and live connection remain HOLD. [Focused pilot readiness evidence](aca-cm-001-pilot-readiness-acceptance.md#original-story-evidence) |
| ACA-038 | Connect actual availability/pricing sources where required. | R | HOLD / not established | Restricted focused source and published synthetic evidence; independent execution and operational acceptance not established. [Focused successor evidence](aca-cm-001-aca038-039-049-acceptance.md#story-evidence) |
| ACA-039 | Configure booking or staff handoff. | R | HOLD / not established | Restricted focused source and published synthetic evidence; independent execution and operational acceptance not established. [Focused successor evidence](aca-cm-001-aca038-039-049-acceptance.md#story-evidence) |
| ACA-040 | Configure human escalation. | R | HOLD / not established | Restricted focused source and published synthetic evidence; independent execution and operational acceptance not established. [Durable recovery evidence](aca-cm-001-durable-scheduling-acceptance.md#original-story-evidence) |
| ACA-041 | Conduct real-world pilot calls. | H | HOLD / not established | Open or not evidenced in retrieved receipts. [Final gap evidence and remaining gates](aca-cm-001-final-gap-evidence.md) |
| ACA-042 | Measure performance and business outcomes. | H | HOLD / not established | Open or not evidenced in retrieved receipts. [Final gap evidence and remaining gates](aca-cm-001-final-gap-evidence.md) |
| ACA-043 | Verify Nigerian telephony availability and routing. | H | HOLD / not established | Open or not evidenced in retrieved receipts. [Final gap evidence and remaining gates](aca-cm-001-final-gap-evidence.md) |
| ACA-044 | Support international phone-number normalization. | R | HOLD / not established | AC14 46332945706 |
| ACA-045 | Test Nigerian English recognition. | H | HOLD / not established | Open or not evidenced in retrieved receipts. [Final gap evidence and remaining gates](aca-cm-001-final-gap-evidence.md) |
| ACA-046 | Evaluate Nigerian Pidgin support. | H | HOLD / not established | Open or not evidenced in retrieved receipts. [Final gap evidence and remaining gates](aca-cm-001-final-gap-evidence.md) |
| ACA-047 | Handle poor connections and call disconnections. | P | HOLD / not established | Master 7201588594 / PR223 grouped evidence; individual criteria unverified |
| ACA-048 | Optimize speech quality and cost. | R | HOLD / not established | Open or not evidenced in retrieved receipts. [Focused voice efficiency evidence](aca-cm-001-voice-efficiency-acceptance.md#original-story-evidence). [Commercial readiness and voice follow-up evidence](aca-cm-001-commercial-readiness-acceptance.md#original-story-evidence) |
| ACA-049 | Define reusable integration interfaces. | R | HOLD / not established | Restricted focused source and published synthetic evidence; independent execution and operational acceptance not established. [Focused successor evidence](aca-cm-001-aca038-039-049-acceptance.md#story-evidence) |
| ACA-050 | Connect the first pilot's operational system. | R | HOLD / not established | Restricted synthetic configuration evidence; actual pilot requirements, hosted configuration and live connection remain HOLD. [Focused pilot readiness evidence](aca-cm-001-pilot-readiness-acceptance.md#original-story-evidence). [Final gap evidence and remaining gates](aca-cm-001-final-gap-evidence.md) |
| ACA-051 | Implement notifications. | P | HOLD / not established | Master 7201588594 / PR223 grouped evidence; individual criteria unverified |
| ACA-052 | Evaluate WhatsApp Business integration. | H | HOLD / not established | Open or not evidenced in retrieved receipts. [Final gap evidence and remaining gates](aca-cm-001-final-gap-evidence.md) |
| ACA-053 | Handle integration failures and retries. | R | HOLD / not established | Restricted focused source and published synthetic evidence; independent execution and operational acceptance not established. [Durable recovery evidence](aca-cm-001-durable-scheduling-acceptance.md#original-story-evidence) |
| ACA-054 | Audit existing dashboard functionality. | P | HOLD / not established | Master 7201588594 / PR223 grouped evidence; individual criteria unverified |
| ACA-055 | Implement tenant onboarding. | P | HOLD / not established | Master 7201588594 / PR223 grouped evidence; individual criteria unverified |
| ACA-056 | Build business knowledge/configuration management. | P | HOLD / not established | Master 7201588594 / PR223 grouped evidence; individual criteria unverified |
| ACA-057 | Display call history and summaries. | P | HOLD / not established | Master 7201588594 / PR223 grouped evidence; individual criteria unverified |
| ACA-058 | Display bookings, requests, and leads. | P | HOLD / not established | Master 7201588594 / PR223 grouped evidence; individual criteria unverified |
| ACA-059 | Implement user roles and permissions. | P | HOLD / not established | Master 7201588594 / PR223 grouped evidence; individual criteria unverified |
| ACA-060 | Add operational analytics. | P | HOLD / not established | Master 7201588594 / PR223 grouped evidence; individual criteria unverified |
| ACA-061 | Audit credentials and secrets. | P | HOLD / not established | Master 7201588594 / PR223 grouped evidence; individual criteria unverified |
| ACA-062 | Secure Twilio webhooks and API endpoints. | P | HOLD / not established | Master 7201588594 / PR223 grouped evidence; individual criteria unverified |
| ACA-063 | Enforce tenant-level authorization. | P | HOLD / not established | Master 7201588594 / PR223 grouped evidence; individual criteria unverified |
| ACA-064 | Define data retention and recording policies. | R | HOLD / not established | PR221 cca66d05742579271e8034720b05e0e8a79816ce |
| ACA-065 | Review applicable privacy requirements, including Nigeria. | R | HOLD / not established | Restricted minimization / draft agreement evidence only; legal adoption and operational acceptance HOLD. [Final gap evidence and remaining gates](aca-cm-001-final-gap-evidence.md) |
| ACA-066 | Handle external provider and database failures. | R | HOLD / not established | Restricted focused source and published synthetic evidence; independent execution and operational acceptance not established. [Durable recovery evidence](aca-cm-001-durable-scheduling-acceptance.md#original-story-evidence) |
| ACA-067 | Add abuse prevention and spending controls. | R | HOLD / not established | Historical focused assertions inspected at eeda7e77; see individual49 reconciliation; successor and hosted acceptance HOLD |
| ACA-068 | Implement backup and recovery. | R | HOLD / not established | PR221 cca66d05742579271e8034720b05e0e8a79816ce |
| ACA-069 | Unit-test voice turn-taking. | R | HOLD / not established | PR223 7266264225 |
| ACA-070 | Test workflow state transitions. | R | HOLD / not established | PR223 7266264225 |
| ACA-071 | Test tenant isolation. | R | HOLD / not established | Historical focused assertions inspected at eeda7e77; see individual49 reconciliation; successor and hosted acceptance HOLD |
| ACA-072 | Build end-to-end conversation tests. | P | HOLD / not established | Master 7201588594 / PR223 grouped evidence; individual criteria unverified |
| ACA-073 | Implement deployment checks. | P | HOLD / not established | Master 7201588594 / PR223 grouped evidence; individual criteria unverified |
| ACA-074 | Add monitoring and alerts. | P | HOLD / not established | Master 7201588594 / PR223 grouped evidence; individual criteria unverified |
| ACA-075 | Establish rollback procedures. | P | HOLD / not established | Master 7201588594 / PR223 grouped evidence; individual criteria unverified |
| ACA-076 | Conduct pilot acceptance testing. | H | HOLD / not established | Open or not evidenced in retrieved receipts. [Final gap evidence and remaining gates](aca-cm-001-final-gap-evidence.md) |
| ACA-077 | Calculate real operating costs. | R | HOLD / not established | Open or not evidenced in retrieved receipts. [Commercial readiness and voice follow-up evidence](aca-cm-001-commercial-readiness-acceptance.md#original-story-evidence) |
| ACA-078 | Define subscription pricing. | R | HOLD / not established | Open or not evidenced in retrieved receipts. [Commercial readiness and voice follow-up evidence](aca-cm-001-commercial-readiness-acceptance.md#original-story-evidence) |
| ACA-079 | Integrate a suitable payment provider. | P | HOLD / not established | Master 7201588594 / PR223 grouped evidence; individual criteria unverified |
| ACA-080 | Implement subscription lifecycle. | P | HOLD / not established | Master 7201588594 / PR223 grouped evidence; individual criteria unverified |
| ACA-081 | Prepare commercial agreements. | R | HOLD / not established | Restricted minimization / draft agreement evidence only; legal adoption and operational acceptance HOLD. [Final gap evidence and remaining gates](aca-cm-001-final-gap-evidence.md) |
| ACA-082 | Build product demonstrations. | R | HOLD / not established | Open or not evidenced in retrieved receipts. [Commercial readiness and voice follow-up evidence](aca-cm-001-commercial-readiness-acceptance.md#original-story-evidence) |
| ACA-083 | Establish customer support operations. | R | HOLD / not established | Open or not evidenced in retrieved receipts. [Commercial readiness and voice follow-up evidence](aca-cm-001-commercial-readiness-acceptance.md#original-story-evidence) |
| ACA-084 | Validate additional business industries. | R | HOLD / not established | PR223 7266264225 |
| ACA-085 | Evaluate target African countries. | H | HOLD / not established | Open or not evidenced in retrieved receipts. [Final gap evidence and remaining gates](aca-cm-001-final-gap-evidence.md) |
| ACA-086 | Expand supported languages. | H | HOLD / not established | Open or not evidenced in retrieved receipts. [Final gap evidence and remaining gates](aca-cm-001-final-gap-evidence.md) |
| ACA-087 | Develop reseller/partner onboarding. | P | HOLD / not established | Master 7201588594 / PR223 grouped evidence; individual criteria unverified |
| ACA-088 | Improve scalability and regional deployment options. | R | HOLD / not established | Open or not evidenced in retrieved receipts. [Focused voice efficiency evidence](aca-cm-001-voice-efficiency-acceptance.md#original-story-evidence). [Commercial readiness and voice follow-up evidence](aca-cm-001-commercial-readiness-acceptance.md#original-story-evidence) |
| ACA-089 | Measure expansion readiness. | H | HOLD / not established | Open or not evidenced in retrieved receipts. [Final gap evidence and remaining gates](aca-cm-001-final-gap-evidence.md) |

## Rerun prevention
Documentation SHA 6e5dc7c1252f6cd9a7c52d53b64fb030e3274478 triggered completed duplicate run 46335837067; excluded from inventory. Workflow narrowed to opened event and explicit action gate in 67dc37ab5312305a55eff7c299dc82ec51bbdd7d. Four formerly unclassified stories now provisional, not closed.


## Combined scheduling evidence reconciliation

Restricted source and published synthetic evidence for ACA025/026/038/039/049: tested SHAs eef07a660949755bb3b4fbe85c9821961568b0f8 and 6315877c56a3d1e0e36f5b2980de42df37d261bc; evidence SHAs b535e8cc6c5bd12dbc14343035be0ff3cbcb53ee and 6c99b543f003028de8ccab9f456dbe850d5a3cac. Four ancestry comparisons and source/test-source inspection support restricted classification only. Evidence association 66/89 (74.16%); no certified completion claim. Separate inventories 407 baseline, 326 broader with overlap, 396 Codex reported local passes (6 skips), 5 Codex reported focused passes, 23 SARIF, historical 2597/2641. No new execution. Provider authentication, booking authorization, durable reconciliation, atomic inventory/price and live staff delivery remain HOLD, as do all existing operational gates. CAP001 CAD0; frozen candidates; original89 including ACA052 extension; Dec5/12/31. Documentation only; no runtime change or activation.


## Durable recovery reconciliation

Evidence association 67/89 (75.28%); R18 P49 H22 U0. Inherited corrected matrix 8afb0172cad9f32bfc967c7a8f4274cde8d4eb2b, durable tested source a59647999833232c6351f693e66a2ae868577b53, evidence 494c39f09b41628f3f8fa13187ba3c4b76a5726d. Seven changed source/test files inspected: tenant-scoped journal, acknowledged reservation, read-only lookup, request/outbox guard, explicit review, route and test assertions. Five reported focused passes not independently reproduced. Provider fencing, authentication, hosted grants, retention of journal payloads, staff least privilege and delivery remain HOLD. Separate inventories 407/326/396/5/5, 23 SARIF, historical 2597/2641. No new execution or operational promotion. CAP001 CAD0, original89 including ACA052 extension, frozen candidates and Dec5/12/31 preserved.


## Voice efficiency restricted evidence reconciliation

Evidence association 70/89 (78.65%); R21 P49 H19 U0. Tested source 7d7a0c7a7c4ee5e96ba024cdc6c94b9cd949baf4; evidence 4a84dba4be3424351d3adbc6fb45c7c8bedaeec7. Eight changed JS files inspected, including five focused test cases. Source supports opt-in stage deadlines, speech ownership cancellation, local frame acceptance metric, stale STT retirement, backpressure and playback watchdog. Model deadlines exclude confirmed scheduling and durable writes; matching marks remain required. Five reported passes not independently reproduced. Actual provider cancellation, expenditure, hosted latency, speech quality, capacity and regional operation remain HOLD. Frame-send callback awaiting is also used with bounds disabled; stalled default-mode transport remains an operational compatibility risk. No runtime correction or new tests. Separate inventories 407/326/396/5/5/5, 23 SARIF, historical2597/2641; CAP001 CAD0, original89 including ACA052 extension, frozen candidates and Dec5/12/31 preserved.


## Commercial readiness restricted evidence reconciliation

R25 P49 H15 U0; 74/89 evidence association (83.15%), not certified completion. Source e4df0b58ce40632d59eebdc9caf18ac8063317c1; earlier tested 92b30d7e2aca8a4e7b75584a99880e718886341a; evidence 9662541b0da21af81db6e1557df36e995adadd94. Source inspection supports exact integer arithmetic for integral aggregate usage, verified tenant identity, separate synthetic signing key, atomic support request/outbox, and default-mode frame timeout. Demo/support test suffix byte-identical across billing correction; voice test and runtime files unchanged by that correction. Four reported passes across two SHAs, one superseded billing failure; not independently reproduced. Approval reference is format-checked, not authenticated owner approval; origin allowlist is not caller authentication; support membership is not staff least privilege. Fractional aggregate rejected, not individual ledger integrity certification. Actual costs, hosted voice/demo, staff delivery, provider and all operational gates HOLD. No runtime changes or new tests. Separate inventories 407/326/396/5/5/5/4, 23 SARIF, historical2597/2641; CAP001 CAD0, original89 including ACA052 extension, frozen candidates and Dec5/12/31 preserved.


## Pilot readiness restricted evidence reconciliation

R28 P49 H12 U0; 77/89 evidence association (86.52%), not certified completion. Tested c49a3a22ff4093ff730ec746a86c5c07c680a012; earlier tested 4b7472e642999f5fb2aba5f06af36acc65af4728; evidence 88885dd57e13611baa8ff415155062362c1bfecf. Earlier three test sections byte-identical; shared ingress fixture changed to tenant-specific synthetic IPs. Four reported passes across two SHAs, one superseded fixture failure; no independent rerun. Restricted evidence supports tenant requirements, revision verification and separate connection gate. Final revision recheck is not an atomic external dispatch fence; configuration revocation can block read-only reconciliation of existing uncertain transactions. Both require corrective acceptance before activation. Actual pilot requirements, owner approval, hosted grants, provider connection, staff policy and all operational gates HOLD. No runtime changes or new tests. Separate inventories 407/326/396/5/5/5/4/4, 23 SARIF, historical2597/2641; CAP001 CAD0, original89 including ACA052 extension, frozen candidates and Dec5/12/31 preserved.

## Individual provisional review

All 49 provisional stories have individual evidence and remaining criteria in the [original49 supplement](aca-cm-001-original49-reconciliation.md). The baseline classification and operational HOLD gates remain in place.


## Gate G1 restricted source reconciliation

R37 P42 H10 U0; 79/89 evidence association (88.76%), not certified completion. Exact source 117647afc575b32fdf0950b39f8357e0aa98c9ff; evidence 172bc1070d3c07b685c8a1c35c7824b001d176e3. Six reported focused passes, no independent rerun. Historical focused test declarations inspected at eeda7e77 for ACA023/024/029/030/034/067/071; restricted historical evidence only, no transfer to successor. ACA065 minimization and ACA081 draft evidence restricted; legal adoption HOLD. Remaining 42 provisional rows not individually validated here. Language denial is not recognition or language expansion evidence. ACA052 six historical rate-limit findings reported at b93c3a0b; artifact bytes not independently reverified in this batch; retain H and 23 recorded SARIF inventory. Three changed inherited suites require affected-case acceptance. Dispatch fence relies on environment gate; removing both gate and managed map can bypass persisted enrollment for direct dispatch. Revocation status view does not consult revocations. Read-only reconciliation before first dispatch requires provider terminal rejection fencing; hosted concurrency and independent clearance HOLD. No runtime changes. CAP001 CAD0, original89 including ACA052, separate407/326/396/5/5/5/4/4/6 inventories, historical2597/2641, frozen candidates and Dec5/12/31 preserved.

## Integrated candidate evidence

The [remaining 42 review](aca-cm-001-integrated-original42.md) adds individually supported restricted classifications as a candidate overlay. The permanent R37 P42 H10 U0 baseline remains. The [integrated acceptance record](aca-cm-001-integrated-technical-acceptance.md) records the exact corrective source, selected execution and remaining gates.
