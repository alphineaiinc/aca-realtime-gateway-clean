BEGIN;
CREATE TABLE public.aca_whatsapp_request_owners (
 request_id bigint PRIMARY KEY, tenant_id integer NOT NULL,account_id text NOT NULL,number_id text NOT NULL,sender text NOT NULL,
 UNIQUE(request_id,tenant_id,account_id,number_id,sender),
 FOREIGN KEY(request_id,tenant_id) REFERENCES public.aca_customer_requests(id,tenant_id),
 FOREIGN KEY(account_id,number_id,tenant_id,sender) REFERENCES public.aca_whatsapp_consents(account_id,number_id,tenant_id,sender)
);
CREATE TABLE public.aca_whatsapp_reminder_fixture (
 reminder_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 account_id text NOT NULL,number_id text NOT NULL,tenant_id integer NOT NULL,sender text NOT NULL,
 request_id bigint NOT NULL,due_at timestamptz NOT NULL,
 state text NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','ready_disabled','denied')),
 UNIQUE(tenant_id,request_id,due_at),
 FOREIGN KEY(account_id,number_id,tenant_id,sender) REFERENCES public.aca_whatsapp_consents(account_id,number_id,tenant_id,sender),
 FOREIGN KEY(request_id,tenant_id,account_id,number_id,sender) REFERENCES public.aca_whatsapp_request_owners(request_id,tenant_id,account_id,number_id,sender)
);
REVOKE ALL ON public.aca_whatsapp_request_owners,public.aca_whatsapp_reminder_fixture FROM PUBLIC;
COMMIT;
