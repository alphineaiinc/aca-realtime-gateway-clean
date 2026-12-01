BEGIN;
CREATE TABLE public.aca_whatsapp_request_owners (
 request_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 tenant_id integer NOT NULL,account_id text NOT NULL,number_id text NOT NULL,sender text NOT NULL,
 confirmation_message_id text NOT NULL,
 workflow_id text NOT NULL,workflow_version integer NOT NULL,intent text NOT NULL,
 details jsonb NOT NULL CHECK(jsonb_typeof(details)='object'),
 confirmed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 UNIQUE(account_id,confirmation_message_id),
 UNIQUE(request_id,tenant_id,account_id,number_id,sender),
 FOREIGN KEY(account_id,confirmation_message_id,number_id,tenant_id,sender)
  REFERENCES public.aca_whatsapp_inbound(account_id,message_id,number_id,tenant_id,sender),
 FOREIGN KEY(workflow_id,workflow_version) REFERENCES public.voice_workflow_definitions(workflow_id,version),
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
REVOKE ALL ON SEQUENCE public.aca_whatsapp_request_owners_request_id_seq, public.aca_whatsapp_reminder_fixture_reminder_id_seq FROM PUBLIC;
COMMIT;
