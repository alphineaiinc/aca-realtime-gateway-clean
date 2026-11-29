BEGIN;
ALTER TABLE public.aca_whatsapp_escalations ADD COLUMN escalation_id bigint GENERATED ALWAYS AS IDENTITY UNIQUE;
ALTER TABLE public.aca_whatsapp_escalations ADD COLUMN assigned_to text;
ALTER TABLE public.aca_whatsapp_escalations ADD COLUMN resolved_at timestamptz;
ALTER TABLE public.aca_whatsapp_escalations ADD CHECK(resolved_at IS NULL OR assigned_to IS NOT NULL);
COMMIT;
