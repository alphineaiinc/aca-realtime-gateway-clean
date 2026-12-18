-- For a release with verified tenant authentication and locale-scoped writes.
-- Leaves the legacy voice_profiles table and all existing data untouched.
BEGIN;
CREATE TABLE public.tenant_voice_profile (
  tenant_id integer NOT NULL REFERENCES public.master_tenants(id) ON DELETE RESTRICT,
  language_code text NOT NULL CHECK (length(language_code) BETWEEN 2 AND 64 AND language_code = btrim(language_code)),
  lang_code text GENERATED ALWAYS AS (language_code) STORED,
  tts_provider text NOT NULL,
  voice_id text,
  tone_preset text NOT NULL DEFAULT 'friendly',
  region_code text,
  stability numeric DEFAULT 0.4,
  similarity_boost numeric DEFAULT 0.8,
  style numeric DEFAULT 0,
  speaking_rate numeric DEFAULT 1,
  pitch_shift numeric DEFAULT 0,
  use_speaker_boost boolean DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (tenant_id, language_code)
);
REVOKE ALL ON public.tenant_voice_profile FROM PUBLIC;
COMMIT;
