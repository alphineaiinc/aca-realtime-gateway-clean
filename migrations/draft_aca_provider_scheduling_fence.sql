-- Inactive provider-side candidate. The ledger and authoritative mutation must share a transaction.
BEGIN;
CREATE TABLE public.aca_provider_scheduling_receipts (
  tenant_id INTEGER NOT NULL CHECK (tenant_id > 0),
  provider_binding TEXT NOT NULL CHECK (provider_binding ~ '^[0-9a-f]{64}$'),
  idempotency_key TEXT NOT NULL CHECK (idempotency_key ~ '^[0-9a-f]{64}$'),
  operation TEXT NOT NULL CHECK (operation IN ('book','cancel','reschedule')),
  request_hash TEXT NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  receipt JSONB NOT NULL CHECK (jsonb_typeof(receipt) = 'object'),
  PRIMARY KEY (tenant_id, provider_binding, idempotency_key),
  CHECK ((receipt->'tenantId' = to_jsonb(tenant_id) AND receipt->>'operation' = operation
    AND receipt->>'providerBinding' = provider_binding AND receipt->>'requestHash' = request_hash
    AND receipt->>'idempotencyKey' = idempotency_key AND receipt->'fenceVersion' = '1'::jsonb
    AND (receipt->>'status' = CASE operation WHEN 'book' THEN 'booked' WHEN 'cancel' THEN 'cancelled' ELSE 'rescheduled' END
      OR (receipt->>'status' = 'rejected' AND receipt->'terminalRejectionFenced' = 'true'::jsonb))) IS TRUE)
);
CREATE FUNCTION public.aca_protect_provider_scheduling_receipt() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  RAISE EXCEPTION 'IMMUTABLE_PROVIDER_SCHEDULING_RECEIPT';
END; $$;
CREATE TRIGGER aca_provider_scheduling_receipt_immutable BEFORE UPDATE OR DELETE ON public.aca_provider_scheduling_receipts
FOR EACH ROW EXECUTE FUNCTION public.aca_protect_provider_scheduling_receipt();
REVOKE ALL ON public.aca_provider_scheduling_receipts FROM PUBLIC;
REVOKE ALL ON FUNCTION public.aca_protect_provider_scheduling_receipt() FROM PUBLIC;
COMMIT;
