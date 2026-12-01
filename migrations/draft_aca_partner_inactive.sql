BEGIN;
ALTER TABLE public.aca_business_identities ADD CONSTRAINT aca087_identity_tenant_email_unique UNIQUE (tenant_id, email);
CREATE TABLE public.aca_partner_owner_approvals (
 grant_id text PRIMARY KEY CHECK (grant_id ~ '^[0-9a-f]{32}$'),
 grant_digest text NOT NULL CHECK (grant_digest ~ '^[0-9a-f]{64}$'),
 issued_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 expires_at timestamptz NOT NULL,
 CHECK (expires_at > issued_at AND expires_at <= issued_at + interval '15 minutes'),
 revoked_at timestamptz,
 consumed_at timestamptz
);
CREATE TABLE public.aca_partner_inactive_registrations (
 registration_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 tenant_id integer NOT NULL UNIQUE REFERENCES public.master_tenants(id) ON DELETE RESTRICT,
 subject_email text NOT NULL,
 FOREIGN KEY (tenant_id, subject_email) REFERENCES public.aca_business_identities(tenant_id, email) ON UPDATE RESTRICT ON DELETE RESTRICT,
 partner_kind text NOT NULL CHECK (partner_kind IN ('referral','reseller')),
 agreement_version text NOT NULL CHECK (agreement_version ~ '^[0-9]+(\.[0-9]+){0,3}$'),
 agreement_digest text NOT NULL CHECK (agreement_digest ~ '^[0-9a-f]{64}$'),
 grant_id text NOT NULL UNIQUE REFERENCES public.aca_partner_owner_approvals(grant_id) ON DELETE RESTRICT,
 accepted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 status text NOT NULL DEFAULT 'inactive' CHECK (status = 'inactive')
);
REVOKE ALL ON public.aca_partner_owner_approvals, public.aca_partner_inactive_registrations FROM PUBLIC;
-- No role creation or provisioning: deployment must explicitly bind a dedicated role.
-- Column-level grants are intentionally not applied by this draft migration.
REVOKE ALL ON SEQUENCE public.aca_partner_inactive_registrations_registration_id_seq FROM PUBLIC;
COMMIT;
