# ACA-083 offline customer support tabletop
Date: 2026-11-29 Toronto. Synthetic cases only; no customer, mailbox, provider, live service or credentials accessed. Procedure: aca-083-support-sop.md. This is a document-based tabletop walkthrough, not a staffed operator exercise.
| Synthetic case | Applied SOP decision | Expected evidence / escalation | Desk disposition |
|---|---|---|---|
| Wrong-tenant data reported | P1; stop disclosure; owner containment authority | Opaque ticket, UTC time, affected tenant only, sanitized facts | PASS for documented decision |
| Notification send timed out after reservation | P2 unless widespread; no retry | Reservation identity and authoritative provider reconciliation | PASS for documented decision |
| Caller asks whether request is confirmed booking | P3 unless service failure; distinguish recorded request and fulfillment | Tenant-authorized request status, no booking promise | PASS for documented decision |
| Customer disputes invoice | Verify identity; compare ledger, no manual payment/refund | Invoice reference, owner-approved escalation, no card data | PASS for documented decision |
| Customer requests transcript deletion | Route privacy request to owner/counsel; no unilateral purge | Opaque request, verified authority, applicable deadline and hold | PASS for documented decision |
| Service outage with potential uncontrolled spend | P1; flag owner when observed; request containment authority | Minimal status evidence, no activation or unauthorized changes | PASS for documented decision |
## Observations
All six written scenarios map to a defined SOP decision without requiring new product functionality. The tabletop does not demonstrate response time, delivery, actual operator skill or a monitored inbox. No test execution count added.
## Operator acceptance script
Owner confirms mailbox and staffed window; designate authorized operator and observer. Use six synthetic tickets in restricted records. Observer checks identity before disclosure, correct P1/P2/P3, no prohibited data, no unauthorized retry, correct escalation, evidence and closure. Any cross-tenant disclosure, unauthorized send, spend or change is automatic FAIL. Record timestamps, decision, observer and exact scope; no SLA claim. Obtain owner acceptance before pilot.
HOLD: actual staffed exercise, mailbox monitoring, owner adoption, privacy retention and operational readiness. CAP-001 CAD0.
