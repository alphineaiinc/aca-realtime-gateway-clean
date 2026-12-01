BEGIN;
-- Reuse the composite key when ACA087 or the existing ownership draft has already supplied it.
DO $$
BEGIN
 IF NOT EXISTS (
  SELECT 1 FROM pg_catalog.pg_constraint
  WHERE conrelid='public.aca_business_identities'::regclass AND contype IN ('p','u')
    AND conkey=ARRAY[
      (SELECT attnum FROM pg_catalog.pg_attribute WHERE attrelid=conrelid AND attname='tenant_id'),
      (SELECT attnum FROM pg_catalog.pg_attribute WHERE attrelid=conrelid AND attname='email')
    ]
 ) THEN
  ALTER TABLE public.aca_business_identities ADD CONSTRAINT aca052_identity_tenant_email_unique UNIQUE(tenant_id,email);
 END IF;
END
$$;
ALTER TABLE public.aca_whatsapp_escalations ADD COLUMN escalation_id bigint GENERATED ALWAYS AS IDENTITY UNIQUE;
ALTER TABLE public.aca_whatsapp_escalations ADD COLUMN assigned_to text;
ALTER TABLE public.aca_whatsapp_escalations ADD COLUMN resolved_at timestamptz;
ALTER TABLE public.aca_whatsapp_escalations ADD CHECK(resolved_at IS NULL OR assigned_to IS NOT NULL);
ALTER TABLE public.aca_whatsapp_escalations ADD FOREIGN KEY(tenant_id,assigned_to)
 REFERENCES public.aca_business_identities(tenant_id,email) ON UPDATE RESTRICT ON DELETE RESTRICT;
REVOKE ALL ON SEQUENCE public.aca_whatsapp_escalations_escalation_id_seq FROM PUBLIC;
-- The caller must be a trusted adapter that validates the business JWT.
CREATE FUNCTION public.aca052_change_handoff(p_tenant integer, p_actor text, p_id bigint, p_action text)
RETURNS TABLE(escalation_id text, resolved_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
 IF p_action IS NULL OR p_action NOT IN ('assign','resolve') THEN RETURN; END IF;
 PERFORM 1 FROM public.aca_business_identities AS i
 WHERE i.tenant_id=p_tenant AND i.email=p_actor AND i.is_active
 FOR SHARE;
 IF NOT FOUND THEN RETURN; END IF;
 RETURN QUERY
 UPDATE public.aca_whatsapp_escalations AS e
 SET assigned_to=CASE WHEN p_action='assign' THEN p_actor ELSE e.assigned_to END,
     resolved_at=CASE WHEN p_action='resolve' THEN clock_timestamp() ELSE e.resolved_at END
 WHERE e.tenant_id=p_tenant AND e.escalation_id=p_id AND e.resolved_at IS NULL
   AND ((p_action='assign' AND e.assigned_to IS NULL) OR (p_action='resolve' AND e.assigned_to=p_actor))
 RETURNING e.escalation_id::text, e.resolved_at;
END
$$;
REVOKE ALL ON FUNCTION public.aca052_change_handoff(integer,text,bigint,text) FROM PUBLIC;
COMMIT;
