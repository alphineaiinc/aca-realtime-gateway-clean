# ACA-057/058 frozen dashboard coverage reconciliation
Exact PR206 1499518318bbe85125e23f6d8180b80a71258b6b. Source inspection: src/voice/requestOverview.js, src/voice/callHistory.js, public/customer-dashboard/app.js.
| Requirement | Actual implemented coverage | Remaining acceptance |
| --- | --- | --- |
| Call history | Latest 100 positive verified voice usage rows with CA-form event identity; same-tenant request join; UTC timestamp, seconds and request metadata | Unmetered and non-Twilio calls not established; browser HOLD |
| Summaries | Request intent/workflow/status metadata only | No conversation summary displayed or new transcript retention authorized |
| Requests | Latest 100 persisted tenant requests; workflow, intent, time, request status and notification acknowledgement | Browser and live tenant acceptance HOLD |
| Bookings | Requests can represent scheduling intent; UI explicitly says availability and fulfillment not confirmed | Authoritative booking system not connected; no confirmed booking state |
| Leads | Generic captured requests may represent lead intent | No separate authoritative lead lifecycle or classification established |
Both handlers require positive safe integer tenant and business role, reject query overrides, use parameterized tenant predicates and no-store responses. UI retains token only in memory, checks generation across async requests, uses textContent, clears on sign-out/pagehide. These are source observations not browser test results.
Reuse actual mounted tenant route PostgreSQL isolation receipt 7263688041 and notification receipt 7264265707; no repeated test. Do not display raw transcripts, contact data, invented bookings or inferred lead statuses. Completion disposition: ACA057/058 remain partial; accurate coverage reconciliation complete. Actual booking/lead adapters, retention-approved summaries and browser acceptance require existing prerequisites and owner authorization. No source modification or feature expansion.
