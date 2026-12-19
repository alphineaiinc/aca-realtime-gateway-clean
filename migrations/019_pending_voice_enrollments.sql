-- Operator intake only. A request is neither a login identity nor a phone route.
-- The existing resolver can only use an active public.tenant_phone_numbers row.
BEGIN;
CREATE TABLE public.aca_pending_voice_enrollments (
  business_name text NOT NULL CHECK (business_name = btrim(business_name) AND length(business_name) BETWEEN 1 AND 255),
  owner_email text NOT NULL CHECK (owner_email = lower(btrim(owner_email)) AND owner_email ~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$'),
  phone_number text PRIMARY KEY CHECK (phone_number ~ '^\+[1-9][0-9]{1,14}$'),
  requested_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (owner_email, business_name)
);
REVOKE ALL ON public.aca_pending_voice_enrollments FROM PUBLIC;
ALTER TABLE public.aca_pending_voice_enrollments ENABLE ROW LEVEL SECURITY;
COMMIT;
