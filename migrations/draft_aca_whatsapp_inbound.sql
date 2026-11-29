BEGIN;
CREATE TABLE public.aca_whatsapp_bindings (
 account_id text NOT NULL, number_id text NOT NULL, tenant_id integer NOT NULL REFERENCES public.master_tenants(id),
 active boolean NOT NULL DEFAULT false, PRIMARY KEY(account_id,number_id), UNIQUE(account_id,number_id,tenant_id)
);
CREATE TABLE public.aca_whatsapp_consents (
 account_id text NOT NULL, number_id text NOT NULL, tenant_id integer NOT NULL, sender text NOT NULL,
 active boolean NOT NULL DEFAULT false, verified_at timestamptz,
 PRIMARY KEY(account_id,number_id,tenant_id,sender),
 FOREIGN KEY(account_id,number_id,tenant_id) REFERENCES public.aca_whatsapp_bindings(account_id,number_id,tenant_id),
 CHECK(NOT active OR verified_at IS NOT NULL)
);
-- Metadata-only durable replay ledger. Message content is not retained.
CREATE TABLE public.aca_whatsapp_inbound (
 account_id text NOT NULL, message_id text NOT NULL, number_id text NOT NULL, tenant_id integer NOT NULL,
 recorded_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(account_id,message_id),
 FOREIGN KEY(account_id,number_id,tenant_id) REFERENCES public.aca_whatsapp_bindings(account_id,number_id,tenant_id)
);
REVOKE ALL ON public.aca_whatsapp_bindings,public.aca_whatsapp_consents,public.aca_whatsapp_inbound FROM PUBLIC;
COMMIT;
