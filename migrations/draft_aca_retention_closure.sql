BEGIN;
CREATE TABLE public.aca_retention_fixture_request_closure (
 request_id bigint PRIMARY KEY, tenant_id integer NOT NULL,
 closed_at timestamptz NOT NULL DEFAULT now(),
 hold_status text NOT NULL DEFAULT 'unknown' CHECK(hold_status IN ('unknown','held','clear')),
 FOREIGN KEY(request_id,tenant_id) REFERENCES public.aca_customer_requests(id,tenant_id)
);
CREATE TABLE public.aca_retention_fixture_conversation_closure (
 account_id text NOT NULL,number_id text NOT NULL,tenant_id integer NOT NULL,sender text NOT NULL,
 closed_at timestamptz NOT NULL DEFAULT now(), observed_updated_at timestamptz NOT NULL,
 hold_status text NOT NULL DEFAULT 'unknown' CHECK(hold_status IN ('unknown','held','clear')),
 PRIMARY KEY(account_id,number_id,tenant_id,sender),
 FOREIGN KEY(account_id,number_id,tenant_id,sender) REFERENCES public.aca_whatsapp_conversations(account_id,number_id,tenant_id,sender)
);
CREATE TABLE public.aca_retention_fixture_message_hold (
 account_id text NOT NULL,message_id text NOT NULL,tenant_id integer NOT NULL,
 hold_status text NOT NULL DEFAULT 'unknown' CHECK(hold_status IN ('unknown','held','clear')),
 PRIMARY KEY(account_id,message_id,tenant_id),
 FOREIGN KEY(account_id,message_id,tenant_id) REFERENCES public.aca_whatsapp_inbound(account_id,message_id,tenant_id)
);
REVOKE ALL ON public.aca_retention_fixture_request_closure,public.aca_retention_fixture_conversation_closure,public.aca_retention_fixture_message_hold FROM PUBLIC;
COMMIT;
