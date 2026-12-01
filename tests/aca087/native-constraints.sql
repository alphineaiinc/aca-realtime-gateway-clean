-- Use only a fresh disposable cluster. These roles are synthetic and confined to the socket-only cluster.
\set ON_ERROR_STOP on
CREATE ROLE aca087_ddl NOLOGIN;
CREATE ROLE aca087_approval LOGIN;
CREATE ROLE aca087_registration LOGIN;
CREATE ROLE aca087_unrelated LOGIN;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE, CREATE ON SCHEMA public TO aca087_ddl;
GRANT USAGE ON SCHEMA public TO aca087_registration, aca087_approval;

SET ROLE aca087_ddl;
-- Legacy prerequisite documented in the integrated runtime. Identity DDL below is authoritative.
CREATE TABLE public.master_tenants(id integer PRIMARY KEY);
\ir ../../migrations/011_verified_business_login.sql
\ir ../../migrations/draft_aca_partner_ownership_onboarding.sql
\ir ../../migrations/draft_aca_partner_ownership_final_closure.sql
\ir ../../migrations/003_partner_rewards.sql
\ir ../../migrations/005_partner_payouts.sql
\ir ../../migrations/draft_aca_partner_inactive.sql

GRANT INSERT (grant_id, tenant_id, subject_email, partner_kind, agreement_version,
  agreement_digest, grant_digest, expires_at), SELECT (grant_id, revoked_at),
  UPDATE (revoked_at) ON public.aca_partner_owner_approvals TO aca087_approval;
GRANT EXECUTE ON FUNCTION public.aca087_register_inactive(text, integer, text, text, text, text, text, bigint, bigint),
 public.aca087_inactive_receipt(text, integer, text, text, text, text, text, bigint) TO aca087_registration;
RESET ROLE;
