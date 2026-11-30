-- Inactive candidate. No pilot assignments, requirements, or approval seeded.
BEGIN;
CREATE TABLE public.aca_pilot_revisions (
  tenant_id INTEGER NOT NULL REFERENCES public.master_tenants(id) ON DELETE RESTRICT,
  revision INTEGER NOT NULL CHECK (revision > 0),
  requirements JSONB NOT NULL CHECK (jsonb_typeof(requirements) = 'object'),
  requirements_digest TEXT NOT NULL CHECK (requirements_digest ~ '^[0-9a-f]{64}$'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (tenant_id, revision)
);
CREATE TABLE public.aca_pilot_verifications (
  tenant_id INTEGER NOT NULL,
  revision INTEGER NOT NULL,
  verification_digest TEXT NOT NULL CHECK (verification_digest ~ '^[0-9a-f]{64}$'),
  approval_ref TEXT NOT NULL,
  verified_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (tenant_id, revision),
  FOREIGN KEY (tenant_id, revision) REFERENCES public.aca_pilot_revisions(tenant_id, revision) ON DELETE RESTRICT
);
CREATE FUNCTION public.aca_reject_pilot_history_change() RETURNS trigger LANGUAGE plpgsql
SET search_path=pg_catalog AS $$ BEGIN RAISE EXCEPTION 'IMMUTABLE_PILOT_HISTORY'; END; $$;
CREATE TRIGGER aca_pilot_revision_immutable BEFORE UPDATE OR DELETE ON public.aca_pilot_revisions
FOR EACH ROW EXECUTE FUNCTION public.aca_reject_pilot_history_change();
CREATE TRIGGER aca_pilot_verification_immutable BEFORE UPDATE OR DELETE ON public.aca_pilot_verifications
FOR EACH ROW EXECUTE FUNCTION public.aca_reject_pilot_history_change();
REVOKE ALL ON FUNCTION public.aca_reject_pilot_history_change() FROM PUBLIC;
REVOKE ALL ON public.aca_pilot_revisions, public.aca_pilot_verifications FROM PUBLIC;
COMMIT;
