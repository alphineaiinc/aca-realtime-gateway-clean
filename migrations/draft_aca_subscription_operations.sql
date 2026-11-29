BEGIN;
-- Synthetic lifecycle only; cannot bind live customer identities.
CREATE TABLE public.aca_subscription_operations (
 tenant_id integer NOT NULL,
 customer_id text NOT NULL,
 livemode boolean NOT NULL DEFAULT false CHECK (livemode=false),
 operation_id text NOT NULL CHECK(operation_id ~ '^[A-Za-z0-9_-]{16,80}$'),
 action text NOT NULL CHECK(action IN ('create','renew','cancel')),
 subscription_id text,
 price_id text NOT NULL CHECK(price_id ~ '^price_[A-Za-z0-9]+$'),
 state text NOT NULL DEFAULT 'reserved' CHECK(state IN ('reserved','uncertain','confirmed')),
 result_subscription_id text,
 sequence_id bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(tenant_id,operation_id),
 FOREIGN KEY(tenant_id,customer_id,livemode) REFERENCES public.aca_stripe_customer_identity(tenant_id,stripe_customer_id,livemode) ON DELETE RESTRICT,
 CHECK ((action='create' AND subscription_id IS NULL) OR (action<>'create' AND subscription_id ~ '^sub_[A-Za-z0-9]+$')),
 CHECK ((state='confirmed' AND result_subscription_id IS NOT NULL) OR (state<>'confirmed' AND result_subscription_id IS NULL))
);
CREATE UNIQUE INDEX aca_subscription_one_unresolved ON public.aca_subscription_operations(tenant_id) WHERE state IN ('reserved','uncertain');
REVOKE ALL ON public.aca_subscription_operations FROM PUBLIC;
COMMIT;
