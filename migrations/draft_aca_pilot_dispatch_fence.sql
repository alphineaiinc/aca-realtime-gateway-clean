-- Inactive successor to the pilot readiness and scheduling journal drafts.
BEGIN;
CREATE TABLE public.aca_pilot_dispatch_revocations (
  tenant_id INTEGER NOT NULL,
  revision INTEGER NOT NULL,
  revoked_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (tenant_id,revision),
  FOREIGN KEY (tenant_id,revision) REFERENCES public.aca_pilot_verifications(tenant_id,revision) ON DELETE RESTRICT
);
CREATE TRIGGER aca_pilot_dispatch_revocation_immutable BEFORE UPDATE OR DELETE ON public.aca_pilot_dispatch_revocations
FOR EACH ROW EXECUTE FUNCTION public.aca_reject_pilot_history_change();
REVOKE ALL ON public.aca_pilot_dispatch_revocations FROM PUBLIC;
CREATE FUNCTION public.aca_protect_pilot_dispatch_proof() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  IF (OLD.payload::jsonb->>'receiptContextVersion') = '1' AND
    ROW(OLD.id,OLD.tenant_id,OLD.call_sid,OLD.workflow_id,OLD.workflow_version,OLD.operation,
        OLD.idempotency_key,OLD.request_hash,OLD.provider_binding,OLD.payload)
    IS DISTINCT FROM
    ROW(NEW.id,NEW.tenant_id,NEW.call_sid,NEW.workflow_id,NEW.workflow_version,NEW.operation,
        NEW.idempotency_key,NEW.request_hash,NEW.provider_binding,NEW.payload) THEN
    RAISE EXCEPTION 'IMMUTABLE_PILOT_DISPATCH_PROOF';
  END IF;
  RETURN NEW;
END; $$;
CREATE TRIGGER aca_pilot_dispatch_proof_immutable BEFORE UPDATE ON public.aca_scheduling_transactions
FOR EACH ROW EXECUTE FUNCTION public.aca_protect_pilot_dispatch_proof();
REVOKE ALL ON FUNCTION public.aca_protect_pilot_dispatch_proof() FROM PUBLIC;
COMMIT;
