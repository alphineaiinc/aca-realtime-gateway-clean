-- Requires the scheduling journal, pilot readiness and pilot dispatch fence drafts.
-- Existing journal rows deliberately retain a NULL claim. Their send history is unknown.
BEGIN;
CREATE TABLE public.aca_pilot_managed_tenants (
  tenant_id INTEGER PRIMARY KEY REFERENCES public.master_tenants(id) ON DELETE RESTRICT,
  enrolled_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
INSERT INTO public.aca_pilot_managed_tenants(tenant_id)
  SELECT DISTINCT tenant_id FROM public.aca_pilot_revisions;
CREATE TRIGGER aca_pilot_enrollment_immutable BEFORE UPDATE OR DELETE ON public.aca_pilot_managed_tenants
FOR EACH ROW EXECUTE FUNCTION public.aca_reject_pilot_history_change();
REVOKE ALL ON public.aca_pilot_managed_tenants FROM PUBLIC;

ALTER TABLE public.aca_scheduling_transactions ADD COLUMN dispatch_claimed_at TIMESTAMPTZ;
CREATE FUNCTION public.aca_protect_dispatch_claim() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  IF OLD.dispatch_claimed_at IS NOT NULL AND NEW.dispatch_claimed_at IS DISTINCT FROM OLD.dispatch_claimed_at THEN
    RAISE EXCEPTION 'IMMUTABLE_DISPATCH_CLAIM';
  END IF;
  RETURN NEW;
END; $$;
CREATE TRIGGER aca_dispatch_claim_immutable BEFORE UPDATE ON public.aca_scheduling_transactions
FOR EACH ROW EXECUTE FUNCTION public.aca_protect_dispatch_claim();
REVOKE ALL ON FUNCTION public.aca_protect_dispatch_claim() FROM PUBLIC;
COMMIT;
