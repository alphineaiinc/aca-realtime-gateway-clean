BEGIN;

-- The current business identity directory already has its own email key.
-- The ownership tables enforce one owner per tenant, independently of that key.
ALTER TABLE public.aca_partner_ownership_acceptances
  DROP CONSTRAINT aca_partner_ownership_acceptances_subject_key;
ALTER TABLE public.aca_partner_ownership
  DROP CONSTRAINT aca_partner_ownership_subject_key;

CREATE FUNCTION public.aca_record_partner_ownership(
  p_tenant_id integer, p_subject text, p_token_exp bigint,
  p_version text, p_digest text, p_explicit boolean
) RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  active_identity boolean;
  approval public.aca_partner_ownership_approvals%ROWTYPE;
  checked_at timestamptz;
  inserted_tenant integer;
BEGIN
  IF p_tenant_id IS NULL OR p_tenant_id < 1 OR p_subject IS NULL OR p_subject = ''
     OR p_token_exp IS NULL OR p_token_exp < 1 THEN
    RETURN 'identity_required';
  END IF;
  IF p_explicit IS DISTINCT FROM TRUE OR p_version IS NULL OR p_version = ''
     OR p_digest IS NULL OR p_digest !~ '^[0-9a-f]{64}$' THEN
    RETURN 'explicit_agreement_required';
  END IF;

  -- Serialize attempts for the tenant even when different subjects submit them.
  PERFORM 1 FROM public.master_tenants AS t WHERE t.id = p_tenant_id FOR NO KEY UPDATE;
  IF NOT FOUND THEN RETURN 'ownership_approval_unavailable'; END IF;

  SELECT i.is_active INTO active_identity
  FROM public.aca_business_identities AS i
  WHERE i.tenant_id = p_tenant_id AND i.email = p_subject
  FOR NO KEY UPDATE;
  IF active_identity IS DISTINCT FROM TRUE THEN RETURN 'ownership_approval_unavailable'; END IF;

  SELECT a.* INTO approval
  FROM public.aca_partner_ownership_approvals AS a
  WHERE a.tenant_id = p_tenant_id AND a.subject = p_subject
  FOR NO KEY UPDATE;
  IF NOT FOUND THEN RETURN 'ownership_approval_unavailable'; END IF;

  -- A second statement after row locking observes the current row versions and wall clock.
  checked_at := clock_timestamp();
  IF p_token_exp <= extract(epoch FROM checked_at) THEN RETURN 'identity_required'; END IF;
  IF approval.revoked OR approval.expires_at <= checked_at
     OR approval.agreement_version <> p_version OR approval.agreement_digest <> p_digest
     OR NOT EXISTS (
       SELECT 1 FROM public.aca_partner_agreement_versions AS g
       WHERE g.version = p_version AND g.agreement_digest = p_digest AND g.adopted
     ) THEN
    RETURN 'ownership_or_agreement_denied';
  END IF;

  BEGIN
    INSERT INTO public.aca_partner_ownership_acceptances
      (tenant_id, subject, agreement_version, agreement_digest, explicit, accepted_at)
    VALUES (p_tenant_id, p_subject, p_version, p_digest, TRUE, checked_at)
    ON CONFLICT (tenant_id) DO NOTHING
    RETURNING tenant_id INTO inserted_tenant;
    IF inserted_tenant IS NULL THEN RETURN 'ownership_conflict'; END IF;

    INSERT INTO public.aca_partner_ownership (tenant_id, subject) VALUES (p_tenant_id, p_subject);
    -- Even a write-side wait must not let an expired authorization become durable.
    checked_at := clock_timestamp();
    IF p_token_exp <= extract(epoch FROM checked_at) THEN
      RAISE SQLSTATE 'AC001';
    END IF;
    IF approval.expires_at <= checked_at THEN
      RAISE SQLSTATE 'AC002';
    END IF;
  EXCEPTION
    WHEN SQLSTATE 'AC001' THEN RETURN 'identity_required';
    WHEN SQLSTATE 'AC002' THEN RETURN 'ownership_or_agreement_denied';
  END;

  RETURN 'ownership_recorded';
END
$$;

-- The operator must grant EXECUTE separately to the trusted offline adapter.
-- The adapter gets no direct table privileges and must verify the token before calling.
REVOKE ALL ON FUNCTION public.aca_record_partner_ownership(integer, text, bigint, text, text, boolean) FROM PUBLIC;
COMMIT;
