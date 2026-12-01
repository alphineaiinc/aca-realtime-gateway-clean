BEGIN;
CREATE TABLE public.aca_partner_owner_approvals (
 grant_id text PRIMARY KEY CHECK (grant_id ~ '^[0-9a-f]{32}$'),
 grant_digest text NOT NULL CHECK (grant_digest ~ '^[0-9a-f]{64}$'),
 revoked_at timestamptz,
 consumed_at timestamptz
);
CREATE TABLE public.aca_partner_inactive_registrations (
 registration_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 tenant_id integer NOT NULL UNIQUE REFERENCES public.master_tenants(id) ON DELETE RESTRICT,
 subject_email text NOT NULL REFERENCES public.aca_business_identities(email) ON DELETE RESTRICT,
 partner_kind text NOT NULL CHECK (partner_kind IN ('referral','reseller')),
 agreement_version text NOT NULL CHECK (agreement_version ~ '^[0-9]+(\.[0-9]+){0,3}$'),
 agreement_digest text NOT NULL CHECK (agreement_digest ~ '^[0-9a-f]{64}$'),
 grant_id text NOT NULL UNIQUE REFERENCES public.aca_partner_owner_approvals(grant_id) ON DELETE RESTRICT,
 accepted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 status text NOT NULL DEFAULT 'inactive' CHECK (status = 'inactive')
);
REVOKE ALL ON public.aca_partner_owner_approvals, public.aca_partner_inactive_registrations FROM PUBLIC;
COMMIT;
