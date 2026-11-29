BEGIN;
CREATE TABLE public.aca_whatsapp_escalations (
 account_id text NOT NULL,message_id text NOT NULL,tenant_id integer NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(account_id,message_id),
 FOREIGN KEY(account_id,message_id,tenant_id) REFERENCES public.aca_whatsapp_inbound(account_id,message_id,tenant_id)
);
ALTER TABLE public.aca_whatsapp_replies ADD UNIQUE(account_id,message_id,tenant_id);
CREATE TABLE public.aca_whatsapp_delivery_fixture (
 account_id text NOT NULL,message_id text NOT NULL,tenant_id integer NOT NULL,
 reservation_id uuid NOT NULL UNIQUE,state text NOT NULL CHECK(state IN ('reserved','uncertain','acknowledged','not_delivered')),
 observation_id text UNIQUE,created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(account_id,message_id),FOREIGN KEY(account_id,message_id,tenant_id) REFERENCES public.aca_whatsapp_replies(account_id,message_id,tenant_id),
 CHECK((state IN ('acknowledged','not_delivered'))=(observation_id IS NOT NULL))
);
REVOKE ALL ON public.aca_whatsapp_escalations,public.aca_whatsapp_delivery_fixture FROM PUBLIC;
COMMIT;
