BEGIN;
CREATE TABLE public.aca_whatsapp_reminder_fixture (
 reminder_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 account_id text NOT NULL,number_id text NOT NULL,tenant_id integer NOT NULL,sender text NOT NULL,
 request_id bigint NOT NULL,due_at timestamptz NOT NULL,
 state text NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','ready_disabled','denied')),
 UNIQUE(tenant_id,request_id,due_at),
 FOREIGN KEY(account_id,number_id,tenant_id,sender) REFERENCES public.aca_whatsapp_consents(account_id,number_id,tenant_id,sender),
 FOREIGN KEY(request_id,tenant_id) REFERENCES public.aca_customer_requests(id,tenant_id)
);
REVOKE ALL ON public.aca_whatsapp_reminder_fixture FROM PUBLIC;
COMMIT;
