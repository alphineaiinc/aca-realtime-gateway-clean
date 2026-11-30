BEGIN;
-- Offline fixture only: identity metadata, never cleared content.
CREATE TABLE public.aca_retention_fixture_content_ledger (
 tenant_id integer NOT NULL REFERENCES public.master_tenants(id),
 record_kind text NOT NULL CHECK(record_kind IN ('inbound','confirmation','request','slots')),
 identity jsonb NOT NULL CHECK(jsonb_typeof(identity)='array'),
 revision timestamptz NOT NULL,
 cleared_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(tenant_id,record_kind,identity,revision)
);
REVOKE ALL ON public.aca_retention_fixture_content_ledger FROM PUBLIC;
COMMIT;
