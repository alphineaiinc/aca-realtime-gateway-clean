-- Run ONLY in a disposable local PostgreSQL database with synthetic fixtures.
-- The harness requires a fresh database, not an existing ACA database.
\set ON_ERROR_STOP on
BEGIN;
CREATE TABLE public.master_tenants(id integer PRIMARY KEY);
CREATE TABLE public.aca_business_identities(email text PRIMARY KEY, tenant_id integer NOT NULL REFERENCES public.master_tenants(id), is_active boolean NOT NULL);
INSERT INTO public.master_tenants VALUES (1),(2);
INSERT INTO public.aca_business_identities VALUES ('fixture@example.test',1,true);
COMMIT;
\ir ../../migrations/draft_aca_partner_inactive.sql
DO $$
BEGIN
  BEGIN
    INSERT INTO public.aca_partner_owner_approvals(grant_id,grant_digest,issued_at,expires_at) VALUES (repeat('a',32),repeat('a',64),now(),now()+interval '16 minutes');
    RAISE EXCEPTION 'unbounded approval accepted';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
END $$;
INSERT INTO public.aca_partner_owner_approvals(grant_id,grant_digest,expires_at) VALUES (repeat('a',32),repeat('a',64),now()+interval '5 minutes'),(repeat('b',32),repeat('b',64),now()+interval '5 minutes');
DO $$
BEGIN
  BEGIN
    INSERT INTO public.aca_partner_inactive_registrations(tenant_id,subject_email,partner_kind,agreement_version,agreement_digest,grant_id) VALUES (2,'fixture@example.test','reseller','1',repeat('a',64),repeat('a',32));
    RAISE EXCEPTION 'cross tenant binding accepted';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
END $$;
INSERT INTO public.aca_partner_inactive_registrations(tenant_id,subject_email,partner_kind,agreement_version,agreement_digest,grant_id) VALUES (1,'fixture@example.test','reseller','1',repeat('a',64),repeat('a',32));
DO $$
BEGIN
  BEGIN
    UPDATE public.aca_business_identities SET tenant_id=2 WHERE email='fixture@example.test';
    RAISE EXCEPTION 'identity reassignment accepted';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO public.aca_partner_inactive_registrations(tenant_id,subject_email,partner_kind,agreement_version,agreement_digest,grant_id) VALUES (1,'fixture@example.test','referral','1',repeat('a',64),repeat('b',32));
    RAISE EXCEPTION 'duplicate accepted';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
END $$;
