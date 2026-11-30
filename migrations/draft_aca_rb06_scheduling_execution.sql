-- Inactive successor to the scheduling journal and dispatch fence drafts.
BEGIN;
CREATE FUNCTION public.aca_protect_rb06_scheduling_proof() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  IF OLD.payload::jsonb->>'receiptContextVersion' = '2' AND
     ROW(OLD.id,OLD.tenant_id,OLD.call_sid,OLD.workflow_id,OLD.workflow_version,OLD.operation,
         OLD.idempotency_key,OLD.request_hash,OLD.provider_binding,OLD.payload)
       IS DISTINCT FROM
     ROW(NEW.id,NEW.tenant_id,NEW.call_sid,NEW.workflow_id,NEW.workflow_version,NEW.operation,
         NEW.idempotency_key,NEW.request_hash,NEW.provider_binding,NEW.payload) THEN
    RAISE EXCEPTION 'IMMUTABLE_SCHEDULING_REQUEST_PROOF';
  END IF;
  IF OLD.receipt IS NOT NULL AND ROW(OLD.receipt,OLD.resolved_at)
     IS DISTINCT FROM ROW(NEW.receipt,NEW.resolved_at) THEN
    RAISE EXCEPTION 'IMMUTABLE_SCHEDULING_TERMINAL_RECEIPT';
  END IF;
  RETURN NEW;
END; $$;
CREATE TRIGGER aca_rb06_proof_immutable BEFORE UPDATE ON public.aca_scheduling_transactions
FOR EACH ROW EXECUTE FUNCTION public.aca_protect_rb06_scheduling_proof();
REVOKE ALL ON FUNCTION public.aca_protect_rb06_scheduling_proof() FROM PUBLIC;
COMMIT;
