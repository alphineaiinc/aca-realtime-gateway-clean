\set ON_ERROR_STOP on
SELECT a.grant_id, a.tenant_id, a.subject_email, a.partner_kind, a.agreement_version,
 a.agreement_digest, a.grant_digest, extract(epoch FROM a.expires_at)::bigint AS expiry
FROM public.aca_partner_owner_approvals a
JOIN public.aca_partner_inactive_registrations r USING (tenant_id)
WHERE a.consumed_at IS NULL AND a.revoked_at IS NULL AND a.expires_at > clock_timestamp()
ORDER BY a.expires_at DESC LIMIT 1
\gset
SET ROLE aca087_registration;
\set ON_ERROR_STOP off
SELECT * FROM public.aca087_register_inactive(:'grant_id', :tenant_id, :'subject_email', :'partner_kind',
 :'agreement_version', :'agreement_digest', :'grant_digest', :expiry, :expiry);
\set duplicate_state :SQLSTATE
\set ON_ERROR_STOP on
RESET ROLE;
SELECT 1 / (:'duplicate_state' = '23505')::int AS duplicate_rejected,
 1 / (SELECT (consumed_at IS NULL)::int FROM public.aca_partner_owner_approvals WHERE grant_id=:'grant_id') AS consumption_rolled_back,
 1 / ((SELECT count(*) FROM public.aca_partner_inactive_registrations WHERE tenant_id=:tenant_id) = 1)::int AS one_durable_registration;
