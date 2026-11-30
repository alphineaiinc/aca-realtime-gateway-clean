-- Inactive schema candidate. Apply only under the ACA scheduling recovery rollout gate.
BEGIN;
CREATE TABLE public.aca_scheduling_transactions (
  id UUID PRIMARY KEY,
  tenant_id INTEGER NOT NULL REFERENCES public.master_tenants(id) ON DELETE RESTRICT,
  call_sid TEXT NOT NULL CHECK (call_sid ~* '^CA[0-9a-f]{32}$'),
  workflow_id TEXT NOT NULL,
  workflow_version INTEGER NOT NULL,
  operation TEXT NOT NULL CHECK (operation IN ('book','cancel','reschedule')),
  idempotency_key TEXT NOT NULL CHECK (idempotency_key ~ '^[0-9a-f]{64}$'),
  request_hash TEXT NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  provider_binding TEXT NOT NULL CHECK (provider_binding ~ '^[0-9a-f]{64}$'),
  payload TEXT NOT NULL,
  receipt JSONB CHECK (receipt IS NULL OR jsonb_typeof(receipt) = 'object'),
  review_request_id BIGINT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  resolved_at TIMESTAMPTZ,
  CHECK ((receipt IS NULL) = (resolved_at IS NULL)),
  UNIQUE (tenant_id, call_sid, operation),
  UNIQUE (tenant_id, idempotency_key),
  FOREIGN KEY (workflow_id, workflow_version) REFERENCES public.voice_workflow_definitions(workflow_id, version),
  FOREIGN KEY (review_request_id, tenant_id) REFERENCES public.aca_customer_requests(id, tenant_id) ON DELETE RESTRICT
);
CREATE UNIQUE INDEX aca_scheduling_transactions_pending_call
  ON public.aca_scheduling_transactions (tenant_id, call_sid) WHERE receipt IS NULL;
CREATE INDEX aca_scheduling_transactions_tenant_created
  ON public.aca_scheduling_transactions (tenant_id, created_at DESC, id);
COMMIT;
