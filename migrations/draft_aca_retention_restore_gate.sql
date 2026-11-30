BEGIN;
CREATE TABLE public.aca_retention_fixture_restore_receipt (
 tenant_id integer PRIMARY KEY REFERENCES public.master_tenants(id),
 checkpoint bigint NOT NULL CHECK(checkpoint>0),
 digest text NOT NULL CHECK(digest ~ '^[a-f0-9]{64}$'),
 reconciled_at timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON public.aca_retention_fixture_restore_receipt FROM PUBLIC;
COMMIT;
