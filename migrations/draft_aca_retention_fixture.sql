BEGIN;
-- Explicit fixture-only permission; absent row or unknown hold fails closed.
CREATE TABLE public.aca_retention_fixture_policy (
 tenant_id integer PRIMARY KEY REFERENCES public.master_tenants(id),
 enabled boolean NOT NULL DEFAULT false, hold_status text NOT NULL DEFAULT 'unknown' CHECK(hold_status IN ('unknown','held','clear')),
 age_seconds integer NOT NULL CHECK(age_seconds BETWEEN 1 AND 86400)
);
CREATE TABLE public.aca_retention_fixture_audit (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 tenant_id integer NOT NULL REFERENCES public.master_tenants(id),
 occurred_at timestamptz NOT NULL DEFAULT now(),
 expired_inbound integer NOT NULL CHECK(expired_inbound BETWEEN 0 AND 100),
 cleared_conversations integer NOT NULL CHECK(cleared_conversations BETWEEN 0 AND 100)
);
REVOKE ALL ON public.aca_retention_fixture_policy,public.aca_retention_fixture_audit FROM PUBLIC;
COMMIT;
