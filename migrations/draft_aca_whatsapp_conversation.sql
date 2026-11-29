BEGIN;
-- Separate channel identity; never synthesize a Twilio call SID.
ALTER TABLE public.aca_customer_requests ADD COLUMN channel text NOT NULL DEFAULT 'voice' CHECK(channel IN ('voice','whatsapp'));
ALTER TABLE public.aca_customer_requests ADD COLUMN channel_request_key text;
ALTER TABLE public.aca_customer_requests ALTER COLUMN call_sid DROP NOT NULL;
ALTER TABLE public.aca_customer_requests ADD CONSTRAINT aca_request_channel_shape CHECK ((channel='voice' AND call_sid IS NOT NULL AND channel_request_key IS NULL) OR (channel='whatsapp' AND call_sid IS NULL AND channel_request_key IS NOT NULL));
CREATE UNIQUE INDEX aca_request_channel_key ON public.aca_customer_requests(tenant_id,channel,channel_request_key) WHERE channel_request_key IS NOT NULL;
CREATE TABLE public.aca_whatsapp_conversations (
 account_id text NOT NULL,number_id text NOT NULL,tenant_id integer NOT NULL,sender text NOT NULL,
 workflow_id text NOT NULL,workflow_version integer NOT NULL,intent text,slots jsonb NOT NULL DEFAULT '{}',
 confirmation_code text, confirmation_expires_at timestamptz,
 CHECK ((confirmation_code IS NULL)=(confirmation_expires_at IS NULL)),updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(account_id,number_id,tenant_id,sender),
 FOREIGN KEY(account_id,number_id,tenant_id,sender) REFERENCES public.aca_whatsapp_consents(account_id,number_id,tenant_id,sender)
);
ALTER TABLE public.aca_whatsapp_inbound ADD UNIQUE(account_id,message_id,tenant_id);
CREATE TABLE public.aca_whatsapp_replies (
 account_id text NOT NULL,message_id text NOT NULL,tenant_id integer NOT NULL,body text NOT NULL CHECK(length(body) BETWEEN 1 AND 4000),
 state text NOT NULL DEFAULT 'disabled' CHECK(state='disabled'), PRIMARY KEY(account_id,message_id),
 FOREIGN KEY(account_id,message_id,tenant_id) REFERENCES public.aca_whatsapp_inbound(account_id,message_id,tenant_id)
);
REVOKE ALL ON public.aca_whatsapp_conversations,public.aca_whatsapp_replies FROM PUBLIC;
COMMIT;
