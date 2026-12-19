-- No market, subscriber, phone assignment or usage permission is granted here.
BEGIN;
CREATE TABLE public.aca_realtime_markets (
  region text NOT NULL CHECK (region ~ '^[A-Z]{2}$'),
  language_code text NOT NULL CHECK (language_code ~ '^[a-z]{2,3}(-[A-Z][a-z]{3})?-[A-Z]{2}$'),
  notice_language text NOT NULL CHECK (notice_language ~ '^[a-z]{2,3}-[A-Z]{2}$'),
  consent_notice text NOT NULL CHECK (length(btrim(consent_notice)) BETWEEN 20 AND 400),
  approval_ref text NOT NULL CHECK (length(btrim(approval_ref)) BETWEEN 1 AND 160),
  enabled boolean NOT NULL DEFAULT false,
  PRIMARY KEY (region, language_code)
);
CREATE TABLE public.aca_realtime_businesses (
  tenant_id integer NOT NULL REFERENCES public.master_tenants(id) ON DELETE RESTRICT,
  phone_number text PRIMARY KEY REFERENCES public.tenant_phone_numbers(phone_number) ON DELETE RESTRICT,
  region text NOT NULL CHECK (region ~ '^[A-Z]{2}$'),
  language_code text NOT NULL CHECK (language_code ~ '^[a-z]{2,3}(-[A-Z][a-z]{3})?-[A-Z]{2}$'),
  public_profile jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(public_profile)='object')
);
REVOKE ALL ON public.aca_realtime_markets, public.aca_realtime_businesses FROM PUBLIC;
-- This definition contains no subscriber data. Both per-tenant controls,
-- market clearance and a separately enabled allowance are still required.
INSERT INTO public.voice_workflow_definitions(workflow_id,version,schema_json,is_active)
VALUES ('request_only',3,'{"cluster_id":"request_only","version":3,"slot_definitions":{"request":{"type":"string"}},"intents":[{"intent":"request","required_slots":["request"],"optional_slots":[],"confirmation_slots":["request"]}],"intake_profile":{"required":["request"],"optional":[],"slotQuestions":{"request":"What would you like to request?"}},"realtime_line":{"kind":"business_information"}}'::jsonb,true);
COMMIT;
