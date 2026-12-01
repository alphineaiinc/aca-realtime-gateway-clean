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
-- Inactive draft: bounded pending content requires retention approval before activation.
CREATE TABLE public.aca_whatsapp_inbound (
 account_id text NOT NULL, message_id text NOT NULL, number_id text NOT NULL, tenant_id integer NOT NULL,
 sender text NOT NULL, pending_text text CHECK(length(pending_text) BETWEEN 1 AND 4000),
 state text NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','staff_review','denied')),
 workflow_id text, workflow_version integer, workflow_status text,
 CHECK ((state IN ('pending','staff_review'))=(pending_text IS NOT NULL)),
 CHECK (state<>'staff_review' OR (workflow_id IS NOT NULL AND workflow_version IS NOT NULL AND workflow_status IS NOT NULL)),
 recorded_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(account_id,message_id), UNIQUE(account_id,message_id,number_id,tenant_id,sender),
 FOREIGN KEY(account_id,number_id,tenant_id,sender) REFERENCES public.aca_whatsapp_consents(account_id,number_id,tenant_id,sender)
);
REVOKE ALL ON public.aca_whatsapp_bindings,public.aca_whatsapp_consents,public.aca_whatsapp_inbound FROM PUBLIC;
COMMIT;
