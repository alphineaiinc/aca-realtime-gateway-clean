-- Owner-managed receipt for a second information number. No extra call budget.
-- Both the primary receipt and additional number must still belong to the tenant.
CREATE TABLE public.aca_voice_additional_lines (
  phone_number text PRIMARY KEY REFERENCES public.tenant_phone_numbers(phone_number),
  tenant_id integer NOT NULL REFERENCES public.master_tenants(id),
  primary_number text NOT NULL REFERENCES public.aca_voice_owner_confirmations(phone_number),
  primary_evidence text NOT NULL REFERENCES public.aca_voice_owner_confirmations(evidence_sha256),
  evidence_sha256 text UNIQUE NOT NULL CHECK (evidence_sha256 ~ '^[a-f0-9]{64}$'),
  confirmed_at timestamptz NOT NULL,
  enabled boolean NOT NULL DEFAULT false,
  CHECK (phone_number <> primary_number AND primary_evidence <> evidence_sha256)
);
REVOKE ALL ON public.aca_voice_additional_lines FROM PUBLIC;
ALTER TABLE public.aca_voice_additional_lines ENABLE ROW LEVEL SECURITY;
