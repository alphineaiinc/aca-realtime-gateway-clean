BEGIN;
ALTER TABLE public.aca_business_identities ADD CONSTRAINT aca087_identity_tenant_email_unique UNIQUE (tenant_id, email);
CREATE TABLE public.aca_partner_owner_approvals (
 grant_id text PRIMARY KEY CHECK (grant_id ~ '^[0-9a-f]{32}$'),
 tenant_id integer NOT NULL,
 subject_email text NOT NULL,
 FOREIGN KEY (tenant_id, subject_email) REFERENCES public.aca_business_identities(tenant_id, email) ON UPDATE RESTRICT ON DELETE RESTRICT,
 partner_kind text NOT NULL CHECK (partner_kind IN ('referral','reseller')),
 agreement_version text NOT NULL CHECK (agreement_version ~ '^[0-9]+(\.[0-9]+){0,3}$'),
 agreement_digest text NOT NULL CHECK (agreement_digest ~ '^[0-9a-f]{64}$'),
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
REVOKE ALL ON SEQUENCE public.aca_partner_inactive_registrations_registration_id_seq FROM PUBLIC;

CREATE FUNCTION public.aca087_register_inactive(
 p_grant text, p_tenant integer, p_subject text, p_kind text, p_version text,
 p_agreement_digest text, p_grant_digest text, p_expiry bigint, p_token_expiry bigint
) RETURNS TABLE(registration_id bigint, status text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
 approval public.aca_partner_owner_approvals%ROWTYPE;
 receipt public.aca_partner_inactive_registrations%ROWTYPE;
 checked_at timestamptz;
BEGIN
 -- Serialize all attempts for this tenant, including separate approvals.
 PERFORM 1 FROM public.master_tenants AS t WHERE t.id = p_tenant FOR NO KEY UPDATE;
 IF NOT FOUND THEN RETURN; END IF;

 PERFORM 1 FROM public.aca_business_identities AS i
 WHERE i.tenant_id = p_tenant AND i.email = p_subject AND i.is_active AND i.verified_at IS NOT NULL
 FOR NO KEY UPDATE;
 IF NOT FOUND THEN RETURN; END IF;

 SELECT a.* INTO approval FROM public.aca_partner_owner_approvals AS a
 WHERE a.grant_id = p_grant FOR NO KEY UPDATE;
 IF NOT FOUND THEN RETURN; END IF;

 checked_at := clock_timestamp();
 IF approval.tenant_id IS DISTINCT FROM p_tenant
    OR approval.subject_email IS DISTINCT FROM p_subject
    OR approval.partner_kind IS DISTINCT FROM p_kind
    OR approval.agreement_version IS DISTINCT FROM p_version
    OR approval.agreement_digest IS DISTINCT FROM p_agreement_digest
    OR approval.grant_digest IS DISTINCT FROM p_grant_digest
    OR extract(epoch FROM approval.expires_at) IS DISTINCT FROM p_expiry
    OR p_token_expiry IS NULL OR p_token_expiry <= extract(epoch FROM checked_at)
    OR approval.issued_at > checked_at OR approval.expires_at <= checked_at
    OR approval.revoked_at IS NOT NULL OR approval.consumed_at IS NOT NULL THEN
  RETURN;
 END IF;

 UPDATE public.aca_partner_owner_approvals AS a SET consumed_at = checked_at
 WHERE a.grant_id = p_grant;

 INSERT INTO public.aca_partner_inactive_registrations AS r
  (tenant_id, subject_email, partner_kind, agreement_version, agreement_digest, grant_id, accepted_at)
 VALUES (p_tenant, p_subject, p_kind, p_version, p_agreement_digest, p_grant, checked_at)
 RETURNING r.* INTO receipt;

 -- A write-side wait must also fail closed. Raising rolls back consumption and registration.
 checked_at := clock_timestamp();
 IF approval.expires_at <= checked_at OR p_token_expiry <= extract(epoch FROM checked_at) THEN
  RAISE EXCEPTION 'Partner onboarding authority expired while writing';
 END IF;
 RETURN QUERY SELECT receipt.registration_id, receipt.status;
END
$$;

CREATE FUNCTION public.aca087_inactive_receipt(
 p_grant text, p_tenant integer, p_subject text, p_kind text, p_version text,
 p_agreement_digest text, p_grant_digest text, p_registration bigint
) RETURNS TABLE(registration_id bigint, status text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
 SELECT r.registration_id, r.status
 FROM public.aca_partner_inactive_registrations AS r
 JOIN public.aca_partner_owner_approvals AS a USING (grant_id)
 WHERE r.grant_id = p_grant AND r.tenant_id = p_tenant AND r.subject_email = p_subject
   AND r.partner_kind = p_kind AND r.agreement_version = p_version
   AND r.agreement_digest = p_agreement_digest AND a.grant_digest = p_grant_digest
   AND a.consumed_at IS NOT NULL AND r.status = 'inactive' AND r.registration_id = p_registration
$$;

REVOKE ALL ON FUNCTION public.aca087_register_inactive(text, integer, text, text, text, text, text, bigint, bigint) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.aca087_inactive_receipt(text, integer, text, text, text, text, text, bigint) FROM PUBLIC;
-- Bind only by an explicit operator grant. The trusted adapter verifies JWT and owner signature.
-- Registration role: USAGE on schema public, EXECUTE on the two functions, no table grants.
-- Approval role: INSERT on (grant_id, tenant_id, subject_email, partner_kind, agreement_version,
-- agreement_digest, grant_digest, expires_at), SELECT on (grant_id, revoked_at),
-- and UPDATE on (revoked_at) only via a one-way revocation guard.
-- Both roles must lack inherited privileges, schema CREATE, and membership in the trusted DDL owner.
CREATE FUNCTION public.aca087_guard_revocation() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
 IF OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL THEN
  RAISE EXCEPTION 'Approval revocation is permanent';
 END IF;
 NEW.revoked_at := clock_timestamp();
 RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION public.aca087_guard_revocation() FROM PUBLIC;
CREATE TRIGGER aca087_guard_revocation BEFORE UPDATE OF revoked_at ON public.aca_partner_owner_approvals
 FOR EACH ROW EXECUTE FUNCTION public.aca087_guard_revocation();
COMMIT;
