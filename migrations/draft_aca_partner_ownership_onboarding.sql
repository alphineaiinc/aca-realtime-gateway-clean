BEGIN;

ALTER TABLE public.aca_business_identities
  ADD CONSTRAINT aca_business_identity_tenant_email_key UNIQUE (tenant_id, email);

CREATE TABLE public.aca_partner_agreement_versions (
  version TEXT PRIMARY KEY CHECK (btrim(version) <> ''),
  agreement_text TEXT NOT NULL CHECK (btrim(agreement_text) <> ''),
  agreement_digest TEXT NOT NULL CHECK (
    agreement_digest = encode(sha256(convert_to(agreement_text, 'UTF8')), 'hex')
  ),
  adopted BOOLEAN NOT NULL DEFAULT FALSE,
  UNIQUE (version, agreement_digest)
);

CREATE FUNCTION public.aca_reject_partner_agreement_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Partner agreement versions are immutable' USING ERRCODE = '55000';
END;
$$;

CREATE TRIGGER aca_partner_agreement_immutable
  BEFORE UPDATE OR DELETE ON public.aca_partner_agreement_versions
  FOR EACH ROW EXECUTE FUNCTION public.aca_reject_partner_agreement_change();

CREATE TABLE public.aca_partner_ownership_approvals (
  tenant_id INTEGER NOT NULL,
  subject TEXT NOT NULL CHECK (subject <> '' AND subject = lower(btrim(subject))),
  agreement_version TEXT NOT NULL,
  agreement_digest TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  revoked BOOLEAN NOT NULL DEFAULT FALSE,
  PRIMARY KEY (tenant_id, subject),
  UNIQUE (tenant_id, subject, agreement_version, agreement_digest),
  FOREIGN KEY (tenant_id, subject)
    REFERENCES public.aca_business_identities(tenant_id, email) ON DELETE RESTRICT,
  FOREIGN KEY (agreement_version, agreement_digest)
    REFERENCES public.aca_partner_agreement_versions(version, agreement_digest) ON DELETE RESTRICT
);

CREATE TABLE public.aca_partner_ownership_acceptances (
  tenant_id INTEGER PRIMARY KEY,
  subject TEXT NOT NULL UNIQUE,
  agreement_version TEXT NOT NULL,
  agreement_digest TEXT NOT NULL,
  explicit BOOLEAN NOT NULL CHECK (explicit),
  accepted_at TIMESTAMPTZ NOT NULL,
  UNIQUE (tenant_id, subject),
  FOREIGN KEY (tenant_id, subject, agreement_version, agreement_digest)
    REFERENCES public.aca_partner_ownership_approvals(tenant_id, subject, agreement_version, agreement_digest)
    ON DELETE RESTRICT
);

CREATE TABLE public.aca_partner_ownership (
  tenant_id INTEGER PRIMARY KEY,
  subject TEXT NOT NULL UNIQUE,
  FOREIGN KEY (tenant_id, subject)
    REFERENCES public.aca_partner_ownership_acceptances(tenant_id, subject) ON DELETE RESTRICT
);

REVOKE ALL ON public.aca_partner_agreement_versions, public.aca_partner_ownership_approvals,
  public.aca_partner_ownership_acceptances, public.aca_partner_ownership FROM PUBLIC;
COMMIT;
