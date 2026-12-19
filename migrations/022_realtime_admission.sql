-- No active line is seeded. One row per approved tenant and line.
CREATE TABLE public.aca_realtime_admission (
  tenant_id integer NOT NULL REFERENCES public.master_tenants(id) ON DELETE RESTRICT,
  phone_number text PRIMARY KEY REFERENCES public.tenant_phone_numbers(phone_number) ON DELETE RESTRICT,
  enabled boolean NOT NULL DEFAULT false,
  monthly_limit integer NOT NULL CHECK (monthly_limit BETWEEN 1 AND 100),
  usage_month date,
  admitted integer NOT NULL DEFAULT 0 CHECK (admitted BETWEEN 0 AND 100),
  active_call text,
  active_until timestamptz,
  CHECK ((active_until IS NULL) = (active_call IS NULL))
);
REVOKE ALL ON public.aca_realtime_admission FROM PUBLIC;
