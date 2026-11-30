BEGIN;
CREATE TABLE public.aca_stripe_provider_authority (
 tenant_id integer NOT NULL,
 stripe_customer_id text NOT NULL,
 livemode boolean NOT NULL,
 provider_account text NOT NULL CHECK (provider_account ~ '^acct_[A-Za-z0-9]+$'),
 currency text NOT NULL CHECK (currency ~ '^[a-z]{3}$'),
 PRIMARY KEY (tenant_id, livemode),
 UNIQUE (tenant_id, stripe_customer_id, livemode, provider_account, currency),
 FOREIGN KEY (tenant_id, stripe_customer_id, livemode)
   REFERENCES public.aca_stripe_customer_identity(tenant_id, stripe_customer_id, livemode)
);
ALTER TABLE public.aca_stripe_event_inbox ADD COLUMN provider_account text
 CHECK (provider_account ~ '^acct_[A-Za-z0-9]+$');
ALTER TABLE public.aca_stripe_invoice_bindings
 ADD COLUMN provider_account text,
 ADD COLUMN currency text,
 ADD CONSTRAINT aca_stripe_invoice_authority FOREIGN KEY
 (tenant_id, stripe_customer_id, livemode, provider_account, currency)
 REFERENCES public.aca_stripe_provider_authority(tenant_id, stripe_customer_id, livemode, provider_account, currency),
 ADD CHECK ((provider_account IS NULL) = (currency IS NULL));
CREATE TABLE public.aca_stripe_subscription_lifecycle (
 subscription_id text NOT NULL CHECK (subscription_id ~ '^sub_[A-Za-z0-9]+$'),
 tenant_id integer NOT NULL,
 stripe_customer_id text NOT NULL,
 livemode boolean NOT NULL,
 provider_account text NOT NULL,
 currency text NOT NULL,
 observed_status text NOT NULL DEFAULT 'unknown' CHECK
   (observed_status IN ('unknown','incomplete','incomplete_expired','trialing','active','past_due','canceled','unpaid','paused')),
 observed_at bigint CHECK (observed_at > 0),
 PRIMARY KEY (provider_account, livemode, subscription_id),
 FOREIGN KEY (tenant_id, stripe_customer_id, livemode, provider_account, currency)
 REFERENCES public.aca_stripe_provider_authority(tenant_id, stripe_customer_id, livemode, provider_account, currency),
 CHECK ((observed_status = 'unknown') = (observed_at IS NULL))
);
CREATE INDEX aca_stripe_subscription_history_idx ON public.aca_stripe_event_inbox
 (provider_account, (payload->'data'->'object'->>'id'))
 WHERE payload->>'type' IN ('customer.subscription.created','customer.subscription.updated','customer.subscription.deleted');
REVOKE ALL ON public.aca_stripe_provider_authority, public.aca_stripe_subscription_lifecycle FROM PUBLIC;
COMMIT;
