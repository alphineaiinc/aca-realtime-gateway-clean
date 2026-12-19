# Shared ACA voice onboarding

## Production default for verified businesses

Use the same Ohio application, inbound database, Twilio routes and OpenAI Realtime session implementation for each approved customer. The engine uses Marin by default, semantic turn detection, interruptions, the 768-token response budget and acknowledgment of playback. The shared service provides information only. No booking, payment, callback or message tools are attached. The existing Alphine AI number retains its own verified profile and optional fictional sales demonstration.

Apply migration 023 once to the inbound database after 007, 008 and 019 through 022. It installs the shared request_only version 3 definition and empty market and customer settings tables. Check SHARED_RECEPTION_READY, REALTIME_ADMISSION_READY and INBOUND_VOICE_SCHEMA_READY on the intended revision. Do not change the shared dashboard database binding or match accounts across databases by numeric ID.

1. For each country and language, reuse the applicable carrier, language, privacy and operating evidence in the ACA Task Master and Technical Master. The operator maintains one aca_realtime_markets row per region and language with an approval reference, reviewed localized AI disclosure that names OpenAI and asks for key 1 after the announcement, and a compatible Twilio notice language. Check spoken playback before enabling a market. Missing or disabled rows block new customer calls. Never accept these fields from caller input or from a business profile.
2. After number and owner verification, call prepareCustomer from scripts/prepare-request-pilot.cjs on an exclusive inbound transaction client with phone, receipt, locale and region. The prior prepareRequestPilot entry also selects the customer default. Optional inputs are a supported Realtime voice, separately authorized monthlyLimit and a reviewed public profile. The profile accepts assistant, industry, services, hours, location, website and tone. No free-form system prompts, private records, credentials or action tools. A saved non-OpenAI provider cannot be substituted silently. Profiles are scoped to the verified business and number. Voice overrides are scoped to tenant and locale.
3. Verify the new inactive binding, matching identity, supported voice, public facts and quota. Registration grants neither login nor metered calls. Without an explicit allowance no admission row is created. The existing admission schema supports 1–100 calls per Toronto calendar month per line, one concurrent call and a 180-second ceiling. Never copy the Alphine AI allowance.
4. Under the customer’s separate activation authority, enable only the verified line, tenant mapping and corresponding admission policy. Require the approved market, then verify the localized notice, consent, greeting, interruptions and completion on that line. Reuse platform evidence across companies. Track regional release and customizations separately.

For rollback, disable only the affected number and its admission, drain active calls and retain usage evidence. Never disable a shared definition to suspend one tenant. Before reverting to a version without customer Realtime support, deactivate affected version 3 lines. Version 2 remains the existing Alphine AI binding. Use prepareSupervisedPilot only for explicit legacy version 1 rehearsals.

Run the offline suite with node --test --test-concurrency=2 test/*.test.js. Synthetic calls do not qualify carriers, languages or markets for production.

## Historical supervised pilot

Issues #130 and #133 in the clean gateway repository. Review against the ACA Task Master and Technical Master, Operational Execution Log rows 164–168 and the subsequent hosted receipts. This candidate is not release authorization.

## What changes

Use the shared application entry point `node index.js`. The isolated `voice-only.js` entry point omits the other APIs and is unsuitable as an in-place replacement. The legacy tenant login, operator provisioning by shared header, public email login and public signup handlers no longer issue accounts or credentials. They deny requests without reading a tenant. If the site did not mount the public router, its paths may still return 404. Communicate the interruption to legacy sign-ins. Existing tokens are not revoked by this change. Neither Gmail confirmation nor a receipt digest is a login credential.

Only an authorized operator with a dedicated database connection can run the internal preparation helper. There is no HTTP endpoint or startup hook for it. Never give it a pool that can switch connections between statements. It creates a new identity pair without a password, API key or JWT, checks both generated IDs, and writes disabled phone and request workflow mappings atomically. A collision, missing receipt, duplicate identity or incompatible workflow aborts preparation. A failed insert can advance sequences even after rollback. Stop and investigate a mismatch without resetting sequences or reusing existing identities.

## Release order

1. Compare the candidate and shared main, preserve automation changes, run complete CI and review account, dashboard, upload, callback and voice behavior. Check every writer, alternate login route and outstanding session. Test the full shared entry point in isolation, including provider settings and failure handling. The simulated provider speech rehearsal does not establish live carrier readiness.
2. With explicit cutover approval, preserve the production deploy and nonsecret configuration references. Verify the rollback target remains available. Check the signed callback URLs against the actual incoming carrier configuration. Keep the number unmapped during the account change. Deploy the reviewed shared build and verify the account denials and unaffected endpoints on all instances. Do not allow an older writer or stale session to claim the new identity.
3. Verify installed migrations before acting. Production already contains 007, 008, 019 and 021. Do not replay them. Review and apply 020 separately if compatible. Confirm runtime access to required fields without exposing owner records to the public. Keep live delivery disabled.
4. After explicit production authorization and verification of the receipt, locale and region, prepare the inactive binding on a dedicated operator connection. Check exactly one matching email, business, tenant, called number and versioned workflow. Verify the line and workflow remain disabled. Validate the reviewed definition before enabling it. A separate controlled change must enable only the intended mapping and tenant config. Do not change other tenants or globally disable a shared workflow.
5. Use a supervised test with a bounded spend, real speech providers, signed POST and a fresh stream grant. Verify greeting, interruption, identity, hours fallback, a request and hang-up. Requests live only in call memory. There is no booking, delivery, recording or hours assertion by the request-only logic. Do not put caller data, credentials or transcripts in logs or receipts.

## Recovery

Disable the affected number first, stop or drain active speech and disable its tenant workflow. Verify denial on a fresh call and verify no unrelated tenant changed. Keep additive tables and evidence. Never restore legacy ID-only login over a newly linked tenant. Use an account-protected fallback or isolate the new identity before restoring the earlier binary. Render rollback restores an application artifact and cannot reverse database or external carrier changes. The isolated artifact rollback tested a health responder only.

## Focused checks

Run `node --test test/ohio-account-guard.test.js` for the account denial, isolated PostgreSQL collision, disabled preparation, synthetic activation and route shutdown. Run `node --test test/voice-only.test.js` for isolated audio and signed routing. The latter uses locally generated Flite speech fixtures, mocked speech providers and real loopback sockets. Keep hosted test environments free of production credentials.
