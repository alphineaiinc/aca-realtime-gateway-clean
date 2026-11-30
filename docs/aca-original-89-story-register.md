# ACA original scope register — recovered source

Source: Library Pasted text.txt, November 17, 2026, ALPHINE AI — MASTER DEVELOPMENT HANDOFF & PENDING TASKS. Original Part 3 reproduced verbatim below. Original proposed stories adopted as frozen scope in issue #129 receipt 7178873594. No new stories or inferred individual acceptance criteria. Distinct from grouped 48 tasks and Development Automation.

# PART 3 — COMPLETE PENDING BACKLOG

We have **13 proposed epics, E00–E12**, covering **89 proposed stories**.

Some tasks may already be partially or fully implemented. The initial audit must establish their real status.

## E00 — Repository Audit and Recovery

**Priority: P0 — FIRST EPIC**

- ACA-001: Audit the complete current repository.
- ACA-002: Verify GitHub, Render deployment, and runtime configuration.
- ACA-003: Audit infrastructure dependencies and unnecessary services.
- ACA-004: Establish baseline smoke tests and reproducible test calls.
- ACA-005: Document the current application architecture.

**Outcome:** Know exactly what exists, what works, and what needs fixing.

## E01 — Universal Realtime Voice Engine

**Priority: P0**

- ACA-006: Fix premature dispatch.
- ACA-007: Verify transcript buffering.
- ACA-008: Improve end-of-turn and silence detection.
- ACA-009: Verify caller interruption/barge-in.
- ACA-010: Verify playback locks.
- ACA-011: Prevent duplicate dispatch and overlapping events.
- ACA-012: Measure and optimize conversation latency.

**Outcome:** Reliable, natural conversations for any business.

## E02 — Universal Conversation and Workflow Engine

**Priority: P0**

- ACA-013: Verify dynamic required-slot schemas.
- ACA-014: Normalize slot names and aliases.
- ACA-015: Fix phone-number accumulation edge cases.
- ACA-016: Prevent repeated questions.
- ACA-017: Support caller corrections.
- ACA-018: Validate dates, times, and time zones.
- ACA-019: Verify workflow state transitions.
- ACA-020: Implement clarification and recovery behavior.

**Additional architectural requirement:**

Required fields and workflows must be configurable rather than hardcoded for individual industries.

**Outcome:** One workflow engine capable of handling different business processes.

## E03 — Universal Actions, Booking and Confirmation

**Priority: P0**

- ACA-021: Verify confirmation summaries.
- ACA-022: Support yes/no/corrections during confirmation.
- ACA-023: Verify booking and request persistence.
- ACA-024: Prevent duplicate transactions.
- ACA-025: Integrate authoritative availability checking where needed.
- ACA-026: Support cancellation and rescheduling where configured.
- ACA-027: Implement customer/business notifications.
- ACA-028: Verify successful completion state.

**Architectural requirement:**

Support configurable actions such as:

- Create appointment
- Create reservation
- Capture lead
- Request callback
- Send notification
- Transfer to human
- Answer knowledge question

The action system must be reusable across industries.

## E04 — Multi-Tenant and Universal Business Configuration

**Priority: P0**

- ACA-029: Repair tenant resolution.
- ACA-030: Remove reliance on the clinic testing fallback.
- ACA-031: Enforce tenant data isolation.
- ACA-032: Audit existing business cluster schemas.
- ACA-033: Build tenant-specific configuration loading.
- ACA-034: Handle unknown tenants safely.
- ACA-035: Validate business configurations.

**Critical architecture requirement:**

A business should be configurable through:

- Business identity
- Industry/cluster
- Business knowledge
- Services and products
- Opening hours
- Policies
- Supported intents
- Workflow definitions
- Required slots
- Allowed actions
- Integrations
- Voice and language preferences
- Human escalation rules

Do not hardcode tenant-specific behavior inside `twilio.js`.

## E05 — First Real Business Pilot

**Priority: P0**

The first pilot may be a resort in Ogun State, Nigeria.

However, this epic is about **validating the universal product**, not creating a separate resort application.

- ACA-036: Collect pilot business requirements.
- ACA-037: Configure the pilot's knowledge and workflows.
- ACA-038: Connect actual availability/pricing sources where required.
- ACA-039: Configure booking or staff handoff.
- ACA-040: Configure human escalation.
- ACA-041: Conduct real-world pilot calls.
- ACA-042: Measure performance and business outcomes.

**Additional requirement:**

Use at least one other business configuration, such as a medical clinic, as a regression-test tenant to verify that the same engine supports multiple industries.

## E06 — Telephony and Speech Localization

**Priority: P1; pilot-critical parts are P0**

- ACA-043: Verify Nigerian telephony availability and routing.
- ACA-044: Support international phone-number normalization.
- ACA-045: Test Nigerian English recognition.
- ACA-046: Evaluate Nigerian Pidgin support.
- ACA-047: Handle poor connections and call disconnections.
- ACA-048: Optimize speech quality and cost.

**Outcome:** International-ready voice infrastructure, beginning with the markets we actually serve.

## E07 — Universal Integration Framework

**Priority: P1; pilot integration is P0**

- ACA-049: Define reusable integration interfaces.
- ACA-050: Connect the first pilot's operational system.
- ACA-051: Implement notifications.
- ACA-052: Evaluate WhatsApp Business integration.
- ACA-053: Handle integration failures and retries.

**Outcome:** Different businesses connect their calendars, booking systems, CRMs, and other tools through adapters.

## E08 — Universal Admin Dashboard and Onboarding

**Priority: P1**

- ACA-054: Audit existing dashboard functionality.
- ACA-055: Implement tenant onboarding.
- ACA-056: Build business knowledge/configuration management.
- ACA-057: Display call history and summaries.
- ACA-058: Display bookings, requests, and leads.
- ACA-059: Implement user roles and permissions.
- ACA-060: Add operational analytics.

**Outcome:** A business can configure and operate Alphine AI without editing source code.

## E09 — Security, Privacy and Reliability

**Priority: P0**

- ACA-061: Audit credentials and secrets.
- ACA-062: Secure Twilio webhooks and API endpoints.
- ACA-063: Enforce tenant-level authorization.
- ACA-064: Define data retention and recording policies.
- ACA-065: Review applicable privacy requirements, including Nigeria.
- ACA-066: Handle external provider and database failures.
- ACA-067: Add abuse prevention and spending controls.
- ACA-068: Implement backup and recovery.

**Outcome:** Safe and dependable service for real customers.

## E10 — Testing, Deployment and Monitoring

**Priority: P0**

- ACA-069: Unit-test voice turn-taking.
- ACA-070: Test workflow state transitions.
- ACA-071: Test tenant isolation.
- ACA-072: Build end-to-end conversation tests.
- ACA-073: Implement deployment checks.
- ACA-074: Add monitoring and alerts.
- ACA-075: Establish rollback procedures.
- ACA-076: Conduct pilot acceptance testing.

**Outcome:** Changes can be deployed without repeatedly breaking working functionality.

## E11 — Billing and Commercialization

**Priority: P1**

- ACA-077: Calculate real operating costs.
- ACA-078: Define subscription pricing.
- ACA-079: Integrate a suitable payment provider.
- ACA-080: Implement subscription lifecycle.
- ACA-081: Prepare commercial agreements.
- ACA-082: Build product demonstrations.
- ACA-083: Establish customer support operations.

**Outcome:** Businesses can subscribe to and pay for Alphine AI.

## E12 — Multi-Industry and Africa Expansion

**Priority: P2**

- ACA-084: Validate additional business industries.
- ACA-085: Evaluate target African countries.
- ACA-086: Expand supported languages.
- ACA-087: Develop reseller/partner onboarding.
- ACA-088: Improve scalability and regional deployment options.
- ACA-089: Measure expansion readiness.

**Outcome:** Alphine AI expands through reusable configurations and proven customer demand.

---

