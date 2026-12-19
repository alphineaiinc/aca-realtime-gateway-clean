const console = require("../voice/voiceLogger").operationalConsole;
// src/routes/voice.js
// Server-side routes for tenant voice profile & preview
// IMPORTANT: This file runs on Node.js (no window/document here)

const express = require("express");
const jwt = require("jsonwebtoken");
const pool = require("../db/pool");
const { voiceDefaults, speechProvider, defaultSpeechVoice } = require("../voice/voiceDefaults");
const { synthesizeSpeech } = require("../../tts");

const router = express.Router();

// Ensure JSON bodies are parsed for this router
router.use(express.json());

// ---------------------------------------------------------------------------
// Middleware: verify JWT and extract tenant_id
// ---------------------------------------------------------------------------
function authenticate(req, res, next) {
  try {
    const raw = req.headers.authorization || "";
    const token = raw.replace("Bearer ", "").trim();
    if (!token) {
      return res
        .status(401)
        .json({ ok: false, error: "Missing Authorization Bearer token" });
    }

    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    if (!decoded || !decoded.tenant_id) {
      return res
        .status(401)
        .json({ ok: false, error: "Invalid token or tenant_id missing" });
    }

    req.tenant_id = decoded.tenant_id;
    req.jwt_payload = decoded;
    return next();
  } catch (err) {
    console.error("🔐 [voice] JWT error:", err);
    return res.status(401).json({ ok: false, error: "Unauthorized" });
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
function normalizeProfilePayload(body = {}) {
  return {
    tts_provider:
      typeof body.tts_provider === "string" && body.tts_provider.trim()
        ? body.tts_provider.trim().toLowerCase()
        : null,
    language_code:
      typeof body.language_code === "string" && body.language_code.trim()
        ? body.language_code.trim()
        : "en-US",
    voice_id:
      typeof body.voice_id === "string" && body.voice_id.trim()
        ? body.voice_id.trim()
        : null,
    stability:
      typeof body.stability === "number"
        ? body.stability
        : 0.5,
    similarity_boost:
      typeof body.similarity_boost === "number"
        ? body.similarity_boost
        : 0.75,
    style:
      typeof body.style === "number"
        ? body.style
        : 0.3,
    speaking_rate:
      typeof body.speaking_rate === "number"
        ? body.speaking_rate
        : 1.0,
    pitch_shift:
      typeof body.pitch_shift === "number"
        ? body.pitch_shift
        : 0,
    use_speaker_boost:
      typeof body.use_speaker_boost === "boolean"
        ? body.use_speaker_boost
        : true,
  };
}

// ---------------------------------------------------------------------------
// GET /api/voice/profile
// (mounted in index.js as app.use("/api/voice", router))
// ---------------------------------------------------------------------------
router.get("/profile", authenticate, async (req, res) => {
  const tenantId = req.tenant_id;

  try {
    const { rows } = await pool.query(
      `
      SELECT
        tenant_id,
        tts_provider,
        language_code,
        voice_id,
        stability,
        similarity_boost,
        style,
        speaking_rate,
        pitch_shift,
        use_speaker_boost,
        created_at,
        updated_at
      FROM public.tenant_voice_profile
      WHERE tenant_id = $1 AND ($2::text IS NULL OR language_code = $2)
      ORDER BY (language_code = (SELECT preferred_lang FROM public.master_tenants WHERE id = $1)) DESC NULLS LAST,
               updated_at DESC, language_code
      LIMIT 1
      `,
      [tenantId, typeof req.query.language_code === "string" ? req.query.language_code.trim() : null]
    );

    if (!rows.length) {
      // Preserve the nullable profile contract for existing clients.
      const provider = speechProvider(process.env);
      return res.json({
        ok: true,
        profile: null,
        defaults: {tts_provider: provider, voice_id: provider === voiceDefaults.provider
          ? defaultSpeechVoice(process.env, req.query.language_code || "en-US") : null},
      });
    }

    const profile = rows[0];

    return res.json({
      ok: true,
      profile,
    });
  } catch (err) {
    console.error("❌ [voice] Error fetching voice profile:", err);
    return res
      .status(500)
      .json({ ok: false, error: "Failed to fetch voice profile" });
  }
});

// ---------------------------------------------------------------------------
// POST /api/voice/profile
// ---------------------------------------------------------------------------
router.post("/profile", authenticate, async (req, res) => {
  const tenantId = req.tenant_id;
  const payload = normalizeProfilePayload(req.body || {});
  if (payload.tts_provider && ![voiceDefaults.provider, "elevenlabs"].includes(payload.tts_provider)) {
    return res.status(400).json({ok:false,error:"Unsupported voice provider"});
  }
  const now = new Date().toISOString();

  try {
    // Keep language profiles independent, including concurrent first saves.
    const result = await pool.query(
      `INSERT INTO public.tenant_voice_profile (
         tenant_id, tts_provider, language_code, voice_id, stability, similarity_boost,
         style, speaking_rate, pitch_shift, use_speaker_boost, created_at, updated_at
       ) VALUES ($1,COALESCE($2::text,$12::text),$3,$4,$5,$6,$7,$8,$9,$10,$11,$11)
       ON CONFLICT (tenant_id, language_code) DO UPDATE SET
         tts_provider = COALESCE($2::text,tenant_voice_profile.tts_provider),
         voice_id = CASE WHEN $13::boolean OR
           ($2::text IS NOT NULL AND $2::text <> tenant_voice_profile.tts_provider)
           THEN EXCLUDED.voice_id ELSE tenant_voice_profile.voice_id END,
         stability = EXCLUDED.stability, similarity_boost = EXCLUDED.similarity_boost,
         style = EXCLUDED.style, speaking_rate = EXCLUDED.speaking_rate,
         pitch_shift = EXCLUDED.pitch_shift, use_speaker_boost = EXCLUDED.use_speaker_boost,
         updated_at = EXCLUDED.updated_at
       RETURNING tenant_id, tts_provider, language_code, voice_id, stability, similarity_boost,
                 style, speaking_rate, pitch_shift, use_speaker_boost, created_at, updated_at`,
      [tenantId, payload.tts_provider, payload.language_code, payload.voice_id,
       payload.stability, payload.similarity_boost, payload.style, payload.speaking_rate,
       payload.pitch_shift, payload.use_speaker_boost, now,
       speechProvider(process.env), Object.hasOwn(req.body || {}, "voice_id")]
    );

    const savedProfile = result.rows[0];
    return res.json({
      ok: true,
      profile: savedProfile,
    });
  } catch (err) {
    console.error("❌ [voice] Error saving voice profile:", err);
    return res
      .status(500)
      .json({ ok: false, error: "Failed to save voice profile" });
  }
});

// ---------------------------------------------------------------------------
// POST /api/voice/preview – generate a preview using the configured speech provider
// (mounted at /api/voice → final path /api/voice/preview)
// ---------------------------------------------------------------------------
router.post("/preview", authenticate, async (req, res) => {
  const tenantId = req.tenant_id;
  const { text, profile } = req.body || {};

  try {
    const trimmedText =
      typeof text === "string" ? text.trim() : "";

    if (!trimmedText) {
      return res
        .status(400)
        .json({ ok: false, error: "Missing or empty 'text' in request body" });
    }

    // Use language_code from profile if provided, else default to en-US
    const langCode =
      (profile &&
        typeof profile.language_code === "string" &&
        profile.language_code.trim()) ||
      "en-US";

    const provider = speechProvider(process.env);
    const selected = typeof profile?.tts_provider === "string" && profile.tts_provider.trim().toLowerCase();
    if (selected && selected !== provider) {
      return res.status(409).json({ok:false,error:"This provider is not enabled for previews on this deployment."});
    }
    const explicitVoiceId =
      profile &&
      typeof profile.voice_id === "string" &&
      profile.voice_id.trim()
        ? profile.voice_id.trim()
        : null;

    console.log("🎧 [voice] Preview request:", {
      tenantId,
      langCode,
      hasProfilePayload: !!profile,
      explicitVoiceId,
    });

    // For preview, request MP3 so the browser <audio> element can play it.
    const audioBuffer = await synthesizeSpeech(trimmedText, langCode, {
      tenantId,
      provider,
      previewDefault: !!profile && Object.hasOwn(profile, "voice_id") && !explicitVoiceId,
      outputFormat: "mp3_44100_128",
      acceptMime: "audio/mpeg",
      explicitVoiceId,
    });

    if (!audioBuffer || !audioBuffer.length) {
      console.error("❌ [voice] synthesizeSpeech returned empty buffer");
      return res
        .status(502)
        .json({ ok: false, error: "TTS engine returned no audio" });
    }

    // Send raw audio back to browser for <audio> element
    res.set({
      "Content-Type": "audio/mpeg",
      "Content-Length": audioBuffer.length,
      "Cache-Control": "no-store",
    });

    return res.send(audioBuffer);
  } catch (err) {
    console.error("❌ [voice] Error generating preview:", err);
    return res
      .status(500)
      .json({ ok: false, error: "Failed to generate voice preview" });
  }
});

module.exports = router;
