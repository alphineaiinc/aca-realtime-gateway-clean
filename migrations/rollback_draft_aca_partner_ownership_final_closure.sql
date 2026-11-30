BEGIN;
DROP FUNCTION public.aca_record_partner_ownership(integer, text, bigint, text, text, boolean);
-- Restore the predecessor schema. If newer data conflicts with its constraints,
-- this transaction aborts and leaves the current schema and all records intact.
ALTER TABLE public.aca_partner_ownership_acceptances
  ADD CONSTRAINT aca_partner_ownership_acceptances_subject_key UNIQUE (subject);
ALTER TABLE public.aca_partner_ownership
  ADD CONSTRAINT aca_partner_ownership_subject_key UNIQUE (subject);
COMMIT;
