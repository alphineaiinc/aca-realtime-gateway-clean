BEGIN;
ALTER TABLE public.aca_retention_fixture_audit ADD COLUMN cleared_requests integer NOT NULL DEFAULT 0 CHECK(cleared_requests BETWEEN 0 AND 100), ADD COLUMN cleared_slots integer NOT NULL DEFAULT 0 CHECK(cleared_slots BETWEEN 0 AND 100);
COMMIT;
