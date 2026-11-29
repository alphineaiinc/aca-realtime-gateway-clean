# ACA-CM-001 original story reconciliation — 2026-11-29

Canonical source: docs/aca-original-89-story-register.md at eca309c3217b86fe2bd640cfa4800c36a4240b71. Runtime baseline PR183 exact 6b45b538252797e4ae18a73d4885b547f8592c01. This is a conservative preliminary evidence mapping, not a source-by-source audit or release acceptance. I = implementation/component evidence in grouped inventory, exact individual verification incomplete; V = verified offline scoped behavior only; P = partial evidence/open acceptance; B = external prerequisite/blocked; U = insufficient evidence, not proven unimplemented. No story marked formally complete. Counts: {"V":2,"I":52,"P":22,"B":11,"U":2}. Grouped task baseline 35/48 implemented, 3 partial, 10 pending is separate. Evidence IDs refer to issue #129 or corrective PR receipts; grouped evidence is not proof for every individual story.

| Story | Original requirement | Status | Evidence / limitation |
|---|---|---|---|
| ACA-001 | Audit the complete current repository. | P | 7201588594; 7201542934; missing or partial acceptance evidence |
| ACA-002 | Verify GitHub, Render deployment, and runtime configuration. | P | 7201588594; 7201542934; missing or partial acceptance evidence |
| ACA-003 | Audit infrastructure dependencies and unnecessary services. | P | 7201588594; 7201542934; missing or partial acceptance evidence |
| ACA-004 | Establish baseline smoke tests and reproducible test calls. | P | 7201588594; 7201542934; missing or partial acceptance evidence |
| ACA-005 | Document the current application architecture. | I | 7201588594; 7178873594; 7151522037; inventory or component evidence, not full story acceptance |
| ACA-006 | Fix premature dispatch. | I | 7201588594; 7178873594; 7151522037; inventory or component evidence, not full story acceptance |
| ACA-007 | Verify transcript buffering. | I | 7201588594; 7178873594; 7151522037; inventory or component evidence, not full story acceptance |
| ACA-008 | Improve end-of-turn and silence detection. | I | 7201588594; 7178873594; 7151522037; inventory or component evidence, not full story acceptance |
| ACA-009 | Verify caller interruption/barge-in. | I | 7201588594; 7178873594; 7151522037; inventory or component evidence, not full story acceptance |
| ACA-010 | Verify playback locks. | I | 7201588594; 7178873594; 7151522037; inventory or component evidence, not full story acceptance |
| ACA-011 | Prevent duplicate dispatch and overlapping events. | I | 7201588594; 7178873594; 7151522037; inventory or component evidence, not full story acceptance; PR188 exact 82f26c15, receipt 7263571505: overlapping caller confirmation exclusion and single adapter execution, actual PostgreSQL PASS; broader turn lifecycle acceptance open. |
| ACA-012 | Measure and optimize conversation latency. | P | 7201588594; 7201542934; missing or partial acceptance evidence |
| ACA-013 | Verify dynamic required-slot schemas. | I | 7201588594; 7178873594; 7151522037; inventory or component evidence, not full story acceptance |
| ACA-014 | Normalize slot names and aliases. | I | 7201588594; 7178873594; 7151522037; inventory or component evidence, not full story acceptance |
| ACA-015 | Fix phone-number accumulation edge cases. | V | 7263180251 and 7263328628: capture and accumulation regression PASS; offline scope |
| ACA-016 | Prevent repeated questions. | I | 7201588594; 7178873594; 7151522037; inventory or component evidence, not full story acceptance |
| ACA-017 | Support caller corrections. | I | 7201588594; 7178873594; 7151522037; inventory or component evidence, not full story acceptance |
| ACA-018 | Validate dates, times, and time zones. | P | PR185 4102f7c0: 3/3 PASS; PR186 31a63445: CI 46316388993, 7/7 scheduling tests PASS, tenant-local relative dates and DST guards; broader interpretation/runtime integration remains partial; PR187 149b5a89, CI 46316665364: 2/2 registry/controller/SQL-boundary synthetic PASS, default registry empty, actual provider and durable DB execution on this path pending.; PR188 receipt 7263571505: confirmed temporal snapshot persisted; PR189 exact 99a102ef, CI 46317233160: 2/2 startup tests PASS; broader natural-language temporal interpretation remains partial. |
| ACA-019 | Verify workflow state transitions. | I | 7201588594; 7178873594; 7151522037; inventory or component evidence, not full story acceptance |
| ACA-020 | Implement clarification and recovery behavior. | I | 7201588594; 7178873594; 7151522037; inventory or component evidence, not full story acceptance |
| ACA-021 | Verify confirmation summaries. | I | 7201588594; 7178873594; 7151522037; inventory or component evidence, not full story acceptance |
| ACA-022 | Support yes/no/corrections during confirmation. | I | 7201588594; 7178873594; 7151522037; inventory or component evidence, not full story acceptance |
| ACA-023 | Verify booking and request persistence. | I | 7201588594; 7178873594; 7151522037; inventory or component evidence, not full story acceptance |
| ACA-024 | Prevent duplicate transactions. | I | 7201588594; 7178873594; 7151522037; inventory or component evidence, not full story acceptance; PR188 receipt 7263571505: concurrent confirmation exclusion and actual migration009 request/outbox persistence PASS; broader transaction lifecycle acceptance open. |
| ACA-025 | Integrate authoritative availability checking where needed. | P | PR186 31a63445: CI 46316388993, 7/7 PASS; trusted synthetic availability evidence binding and expiry, no runtime provider adapter connected; actual authoritative availability pending; PR187 149b5a89, CI 46316665364: 2/2 registry/controller/SQL-boundary synthetic PASS, default registry empty, actual provider and durable DB execution on this path pending.; PR188 receipt 7263571505 actual PostgreSQL request persistence PASS; PR189 exact 99a102ef CI 46317233160: 2/2 immutable startup-to-controller tests PASS; production registry empty; actual provider availability acceptance remains open. |
| ACA-026 | Support cancellation and rescheduling where configured. | P | PR186 31a63445: CI 46316388993, 7/7 PASS; configured staff-review request boundary, no booking mutation; authorized provider-backed cancellation/rescheduling and session integration acceptance pending; PR187 149b5a89, CI 46316665364: 2/2 registry/controller/SQL-boundary synthetic PASS, default registry empty, actual provider and durable DB execution on this path pending.; PR188 receipt 7263571505: actual controller reschedule request and outbox persistence PASS; PR189 startup integration PASS; no existing booking mutation; authorized provider-backed change acceptance open. |
| ACA-027 | Implement customer/business notifications. | I | 7201588594; 7178873594; 7151522037; inventory or component evidence, not full story acceptance |
| ACA-028 | Verify successful completion state. | I | 7201588594; 7178873594; 7151522037; inventory or component evidence, not full story acceptance |
| ACA-029 | Repair tenant resolution. | I | 7201588594; 7178873594; 7151522037; inventory or component evidence, not full story acceptance |
| ACA-030 | Remove reliance on the clinic testing fallback. | I | 7201588594; 7178873594; 7151522037; inventory or component evidence, not full story acceptance |
| ACA-031 | Enforce tenant data isolation. | I | 7201588594; 7178873594; 7151522037; inventory or component evidence, not full story acceptance |
| ACA-032 | Audit existing business cluster schemas. | I | 7201588594; 7178873594; 7151522037; inventory or component evidence, not full story acceptance |
| ACA-033 | Build tenant-specific configuration loading. | I | 7201588594; 7178873594; 7151522037; inventory or component evidence, not full story acceptance |
| ACA-034 | Handle unknown tenants safely. | I | 7201588594; 7178873594; 7151522037; inventory or component evidence, not full story acceptance |
| ACA-035 | Validate business configurations. | I | 7201588594; 7178873594; 7151522037; inventory or component evidence, not full story acceptance |
| ACA-036 | Collect pilot business requirements. | B | 7201588594; actual pilot/provider/customer prerequisite not available under current authorization |
| ACA-037 | Configure the pilot's knowledge and workflows. | B | 7201588594; actual pilot/provider/customer prerequisite not available under current authorization |
| ACA-038 | Connect actual availability/pricing sources where required. | B | 7201588594; actual pilot/provider/customer prerequisite not available under current authorization |
| ACA-039 | Configure booking or staff handoff. | P | 7201588594; 7201542934; missing or partial acceptance evidence |
| ACA-040 | Configure human escalation. | P | 7201588594; 7201542934; missing or partial acceptance evidence |
| ACA-041 | Conduct real-world pilot calls. | B | 7201588594; actual pilot/provider/customer prerequisite not available under current authorization |
| ACA-042 | Measure performance and business outcomes. | B | 7201588594; actual pilot/provider/customer prerequisite not available under current authorization |
| ACA-043 | Verify Nigerian telephony availability and routing. | B | 7201588594; actual pilot/provider/customer prerequisite not available under current authorization |
| ACA-044 | Support international phone-number normalization. | V | 7263180251 and 46314316759: international callback normalization tests; market coverage not certified |
| ACA-045 | Test Nigerian English recognition. | B | 7201588594; actual pilot/provider/customer prerequisite not available under current authorization |
| ACA-046 | Evaluate Nigerian Pidgin support. | B | 7201588594; actual pilot/provider/customer prerequisite not available under current authorization |
| ACA-047 | Handle poor connections and call disconnections. | I | 7201588594; 7178873594; 7151522037; inventory or component evidence, not full story acceptance |
| ACA-048 | Optimize speech quality and cost. | P | 7201588594; 7201542934; missing or partial acceptance evidence |
| ACA-049 | Define reusable integration interfaces. | I | 7201588594; 7178873594; 7151522037; inventory or component evidence, not full story acceptance |
| ACA-050 | Connect the first pilot's operational system. | B | 7201588594; actual pilot/provider/customer prerequisite not available under current authorization |
| ACA-051 | Implement notifications. | I | 7201588594; 7178873594; 7151522037; inventory or component evidence, not full story acceptance |
| ACA-052 | Evaluate WhatsApp Business integration. | U | Owner freeze 7178873594: evaluation-only, outcome not verified |
| ACA-053 | Handle integration failures and retries. | I | 7201588594; 7178873594; 7151522037; inventory or component evidence, not full story acceptance |
| ACA-054 | Audit existing dashboard functionality. | I | 7201588594; 7178873594; 7151522037; inventory or component evidence, not full story acceptance |
| ACA-055 | Implement tenant onboarding. | I | 7201588594; 7178873594; 7151522037; inventory or component evidence, not full story acceptance |
| ACA-056 | Build business knowledge/configuration management. | I | 7201588594; 7178873594; 7151522037; inventory or component evidence, not full story acceptance |
| ACA-057 | Display call history and summaries. | P | Dashboard inventory exists; admin /data returns empty entries; tenant call-history acceptance not established; PR190 917144b0 CI 46317502758: 2/2 PASS, privacy-minimized recorded request history only; all-call history and summaries not implemented or verified by this change.; PR191 81d2154b receipt 7263688041: actual mounted tenant call-history PostgreSQL CI 46317758034 1/1 PASS; metered calls and structured request association only; browser blocked by local Chromium administrator policy; all-call coverage remains open. |
| ACA-058 | Display bookings, requests, and leads. | P | Durable request component evidence; dashboard display not established; PR190 917144b0 CI 46317502758: 2/2 PASS, authenticated request overview and UI committed; actual PostgreSQL and browser acceptance, authoritative booking/lead classifications remain open.; PR191 receipt 7263688041: actual request overview PostgreSQL PASS; catalog capture_request and migration009 do not establish booking fulfillment or lead lifecycle; retain request-only status; browser acceptance remains open. |
| ACA-059 | Implement user roles and permissions. | I | 7201588594; 7178873594; 7151522037; inventory or component evidence, not full story acceptance |
| ACA-060 | Add operational analytics. | I | 7201588594; 7178873594; 7151522037; inventory or component evidence, not full story acceptance |
| ACA-061 | Audit credentials and secrets. | P | 7201588594; 7201542934; missing or partial acceptance evidence |
| ACA-062 | Secure Twilio webhooks and API endpoints. | I | 7263328628 and 7263377172: pinned routing tests and CodeQL; live acceptance pending |
| ACA-063 | Enforce tenant-level authorization. | I | 7263081398: isolated carrier tenant binding; full tenant authorization acceptance pending; PR191 receipt 7263688041: actual PostgreSQL mounted tenant routes, shared call identifier isolation, revoked identity and override denial PASS; broader authorization acceptance remains open. |
| ACA-064 | Define data retention and recording policies. | P | 7263033715 and 7263081398: notice enforcement; legal wording, retention and playback remain open; PR191 receipt 7263688041: minimal history projection uses existing records, no new transcript storage or retention; legal/operational retention approval remains open. |
| ACA-065 | Review applicable privacy requirements, including Nigeria. | P | 7201588594; 7201542934; missing or partial acceptance evidence |
| ACA-066 | Handle external provider and database failures. | I | 7201588594; 7178873594; 7151522037; inventory or component evidence, not full story acceptance |
| ACA-067 | Add abuse prevention and spending controls. | I | 7201588594; 7178873594; 7151522037; inventory or component evidence, not full story acceptance |
| ACA-068 | Implement backup and recovery. | P | 7209560682 local DPAPI pass; full custody and protected recovery HOLD |
| ACA-069 | Unit-test voice turn-taking. | I | 7201588594; 7178873594; 7151522037; inventory or component evidence, not full story acceptance |
| ACA-070 | Test workflow state transitions. | I | 7201588594; 7178873594; 7151522037; inventory or component evidence, not full story acceptance |
| ACA-071 | Test tenant isolation. | I | 7201588594; 7178873594; 7151522037; inventory or component evidence, not full story acceptance |
| ACA-072 | Build end-to-end conversation tests. | I | 7201588594; 7178873594; 7151522037; inventory or component evidence, not full story acceptance |
| ACA-073 | Implement deployment checks. | I | 7201588594; 7178873594; 7151522037; inventory or component evidence, not full story acceptance |
| ACA-074 | Add monitoring and alerts. | I | 7201588594; 7178873594; 7151522037; inventory or component evidence, not full story acceptance |
| ACA-075 | Establish rollback procedures. | I | 7201588594; 7178873594; 7151522037; inventory or component evidence, not full story acceptance |
| ACA-076 | Conduct pilot acceptance testing. | B | 7201588594; actual pilot/provider/customer prerequisite not available under current authorization |
| ACA-077 | Calculate real operating costs. | P | 7201588594; 7201542934; missing or partial acceptance evidence; PR192 receipt 7263761903: actual PostgreSQL metered customer charge estimate PASS; supplier invoice allocation and currency evidence not reconciled; no actual operating cost claim.; No new supplier-cost evidence reconciled; retain verified customer charge calculation, not operating cost. |
| ACA-078 | Define subscription pricing. | I | 7201588594; 7178873594; 7151522037; inventory or component evidence, not full story acceptance; PR192 receipt 7263761903: immutable pricing and tenant scoped estimate PASS; adopted commercial subscription pricing remains separate.; Retain PR192 receipt 7263761903; no new adopted commercial pricing. |
| ACA-079 | Integrate a suitable payment provider. | I | 7201588594; 7178873594; 7151522037; inventory or component evidence, not full story acceptance; PR193 receipt 7263793451: synthetic existing provider event observations PASS; live settlement acceptance remains open, no provider transactions.; Retain PR193 receipt 7263793451; synthetic lifecycle tests do not establish live settlement. |
| ACA-080 | Implement subscription lifecycle. | I | 7201588594; 7178873594; 7151522037; inventory or component evidence, not full story acceptance; PR193 receipt 7263793451: 1/1 PostgreSQL observations PASS; PR194 exact 098d4b4b CI 46318705180: 4/4 synthetic entitlement decision tests PASS; default disabled, no actual service admission wiring or creation/renewal/cancellation execution.; PR195 receipt 7263851759 3/3 Twilio admission tests PASS; PR196 receipt 7263884253 1/1 PostgreSQL lifecycle PASS; PR197 receipt 7263926953 1/1 PostgreSQL reconciliation PASS; PR198 exact 98b249d7 recovery and synthetic Twilio integration committed, CI 46319636898 pending; live activation and independent acceptance remain open. |
| ACA-081 | Prepare commercial agreements. | P | 7201588594; 7201542934; missing or partial acceptance evidence |
| ACA-082 | Build product demonstrations. | I | 7201588594; 7178873594; 7151522037; inventory or component evidence, not full story acceptance |
| ACA-083 | Establish customer support operations. | U | Customer support operational acceptance evidence not retrieved |
| ACA-084 | Validate additional business industries. | I | 7201588594; 7178873594; 7151522037; inventory or component evidence, not full story acceptance |
| ACA-085 | Evaluate target African countries. | B | 7201588594; actual pilot/provider/customer prerequisite not available under current authorization |
| ACA-086 | Expand supported languages. | P | 7201588594; 7201542934; missing or partial acceptance evidence |
| ACA-087 | Develop reseller/partner onboarding. | I | 7201588594; 7178873594; 7151522037; inventory or component evidence, not full story acceptance |
| ACA-088 | Improve scalability and regional deployment options. | P | 7201588594; 7201542934; missing or partial acceptance evidence |
| ACA-089 | Measure expansion readiness. | P | 7201588594; 7201542934; missing or partial acceptance evidence |
