"use strict";

const { bindInvoice } = require("./stripeInvoiceBinding");

// Internal provisioning only. The supplied client must be platform-scoped.
async function verifyAndBindInvoice(pool, stripe, input) {
  const { invoiceId, tenantId, stripeInvoiceId, amountCents, livemode } = input;
  if (!/^in_[A-Za-z0-9]+$/.test(stripeInvoiceId ?? "") || !Number.isSafeInteger(tenantId) || tenantId < 1 ||
      !Number.isSafeInteger(invoiceId) || invoiceId < 1 || !Number.isSafeInteger(amountCents) ||
      amountCents < 1 || typeof livemode !== "boolean") throw Error("INVALID_BINDING");
  const { rows: [binding] } = await pool.query(
    `SELECT stripe_customer_id, provider_account, currency FROM public.aca_stripe_provider_authority
     WHERE tenant_id=$1 AND livemode=$2 AND currency='usd'`, [tenantId, livemode]
  );
  if (!binding) throw Error("PROVIDER_AUTHORITY_UNAVAILABLE");
  const account = await stripe.accounts.retrieveCurrent();
  if (account?.object !== "account" || account.id !== binding.provider_account) throw Error("PROVIDER_ACCOUNT_MISMATCH");

  const invoice = await stripe.invoices.retrieve(stripeInvoiceId);
  if (!invoice || invoice.id !== stripeInvoiceId || invoice.object !== "invoice" || invoice.livemode !== livemode ||
      invoice.currency !== binding.currency || invoice.status !== "open" || invoice.amount_due !== amountCents ||
      invoice.amount_remaining !== amountCents || invoice.amount_paid !== 0 ||
      invoice.customer !== binding.stripe_customer_id) throw Error("PROVIDER_INVOICE_MISMATCH");
  return bindInvoice(pool, {
    invoiceId, tenantId, stripeInvoiceId, stripeCustomerId: invoice.customer, amountCents, livemode,
    providerAccount: binding.provider_account, currency: binding.currency,
  });
}
module.exports = { verifyAndBindInvoice };
