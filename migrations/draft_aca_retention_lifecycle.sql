BEGIN;
-- Preserve reply identity and FK edges; null content is a terminal tombstone.
ALTER TABLE public.aca_whatsapp_replies ALTER COLUMN body DROP NOT NULL;
ALTER TABLE public.aca_whatsapp_replies ADD COLUMN content_cleared_at timestamptz;
ALTER TABLE public.aca_whatsapp_replies ADD CHECK((body IS NULL)=(content_cleared_at IS NOT NULL));
ALTER TABLE public.aca_whatsapp_delivery_fixture ADD COLUMN terminal_observed_at timestamptz;
-- Historical terminal rows have no authoritative terminal timestamp; never infer it.
CREATE TABLE public.aca_retention_fixture_tombstones (
 tenant_id integer NOT NULL REFERENCES public.master_tenants(id),
 account_id text NOT NULL,message_id text NOT NULL,
 cleared_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(tenant_id,account_id,message_id),
 FOREIGN KEY(account_id,message_id,tenant_id) REFERENCES public.aca_whatsapp_replies(account_id,message_id,tenant_id)
);
ALTER TABLE public.aca_retention_fixture_audit ADD COLUMN cleared_replies integer NOT NULL DEFAULT 0 CHECK(cleared_replies BETWEEN 0 AND 100);
REVOKE ALL ON public.aca_retention_fixture_tombstones FROM PUBLIC;
COMMIT;
