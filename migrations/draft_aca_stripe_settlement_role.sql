-- Offline candidate. Requires the existing NOLOGIN settlement role and financial authority schema.
BEGIN;
GRANT USAGE ON SCHEMA public TO aca_financial_settlement;

GRANT SELECT (event_id, payload, provider_account, reconciled_at, created_at),
      UPDATE (reconciled_at, reconciliation_outcome)
ON public.aca_stripe_event_inbox TO aca_financial_settlement;

GRANT SELECT (stripe_invoice_id, stripe_customer_id, amount_cents, livemode,
              provider_account, currency, invoice_id, tenant_id)
ON public.aca_stripe_invoice_bindings TO aca_financial_settlement;

GRANT SELECT (id, tenant_id, amount_usd, status),
      UPDATE (status, paid_at, payment_method, payment_reference)
ON public.billing_invoices TO aca_financial_settlement;

-- ON CONFLICT(event_id) requires SELECT on the conflict key.
GRANT SELECT (event_id), INSERT (event_id, invoice_id, tenant_id)
ON public.aca_billing_notification_outbox TO aca_financial_settlement;

GRANT SELECT (provider_account, subscription_id, livemode, stripe_customer_id, currency),
      UPDATE (observed_status, observed_at)
ON public.aca_stripe_subscription_lifecycle TO aca_financial_settlement;
COMMIT;
