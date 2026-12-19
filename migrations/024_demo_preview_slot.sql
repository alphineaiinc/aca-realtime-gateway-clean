-- One temporary test snapshot per demo line. No customer routes or permissions.
-- Losing this unlogged slot on crash or failover closes the preview.
CREATE UNLOGGED TABLE public.aca_demo_previews (
  phone_number text PRIMARY KEY REFERENCES public.aca_realtime_admission(phone_number) ON DELETE CASCADE,
  tenant_id integer NOT NULL,
  digest text NOT NULL CHECK (digest ~ '^[0-9a-f]{64}$'),
  issued_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  expires_at timestamptz NOT NULL,
  attempts_left smallint NOT NULL DEFAULT 3 CHECK (attempts_left BETWEEN 0 AND 3),
  used_at timestamptz,
  display_name text NOT NULL CHECK (length(display_name) BETWEEN 1 AND 96),
  public_profile jsonb NOT NULL CHECK (jsonb_typeof(public_profile)='object'),
  CHECK (expires_at > issued_at AND expires_at <= issued_at + interval '20 minutes')
);
REVOKE ALL ON public.aca_demo_previews FROM PUBLIC;
ALTER TABLE public.aca_demo_previews ENABLE ROW LEVEL SECURITY;
