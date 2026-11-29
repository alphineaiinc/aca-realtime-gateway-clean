BEGIN;
-- Extend the existing reservation ledger, not a second outbox state machine.
-- Existing orphan records must be reconciled before this migration can apply.
ALTER TABLE public.aca_request_email_reservations
 ADD CONSTRAINT aca_request_email_bound_outbox FOREIGN KEY (request_id,tenant_id)
 REFERENCES public.aca_customer_requests(id,tenant_id) ON DELETE RESTRICT;
COMMIT;
