-- Operator receipt only. No membership, credentials, phone route or grants.
-- Changes to the confirmed fields require withdrawal of the receipt first.
BEGIN;
ALTER TABLE public.aca_pending_voice_enrollments
  ADD CONSTRAINT aca_voice_enrollment_binding UNIQUE(phone_number, business_name, owner_email);
CREATE TABLE public.aca_voice_owner_confirmations (
  phone_number text PRIMARY KEY,
  business_name text NOT NULL,
  owner_email text NOT NULL,
  confirmed_at timestamptz NOT NULL,
  evidence_sha256 text UNIQUE NOT NULL CHECK(evidence_sha256 ~ '^[a-f0-9]{64}$'),
  tenant_id integer REFERENCES public.master_tenants(id) ON DELETE RESTRICT,
  FOREIGN KEY (phone_number, business_name, owner_email)
    REFERENCES public.aca_pending_voice_enrollments(phone_number, business_name, owner_email)
    ON DELETE RESTRICT ON UPDATE RESTRICT
);
REVOKE ALL ON public.aca_voice_owner_confirmations FROM PUBLIC;
ALTER TABLE public.aca_voice_owner_confirmations ENABLE ROW LEVEL SECURITY;
COMMIT;
