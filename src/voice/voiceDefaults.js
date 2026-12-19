"use strict";

// ACA's product defaults. Voice selection is independent from permission
// to start a call, relay microphone audio or execute a business workflow.
const voiceDefaults = Object.freeze({
  provider: "openai",
  voice: "marin",
  realtimeModel: "gpt-realtime-mini",
  speechModel: "gpt-4o-mini-tts"
});

// The existing deployment override is server-controlled. An old default
// saved by the profile editor is not authorization to switch processors.
function speechProvider(env) {
  return String(env.TTS_PROVIDER || "").trim().toLowerCase() === "elevenlabs"
    ? "elevenlabs" : voiceDefaults.provider;
}

const SUPPORTED_OPENAI_VOICES = new Set([
  "alloy",
  "echo",
  "fable",
  "onyx",
  "nova",
  "shimmer",
  "coral",
  "verse",
  "ballad",
  "ash",
  "sage",
  "marin",
  "cedar",
]);

function normalizeOpenAiVoice(value) {
  const trimmed = String(value || "").trim().toLowerCase();
  if (!trimmed) return null;
  return SUPPORTED_OPENAI_VOICES.has(trimmed) ? trimmed : null;
}

// The same lookup serves both the profile API and audio generation.
// Locale overrides take priority over a deployment-wide voice.
function defaultSpeechVoice(env, langCode) {
  const locale = String(langCode || "").trim().toUpperCase();
  const key = /^[A-Z]{2,3}(?:-[A-Z0-9]{2,8}){0,2}$/.test(locale)
    ? "OPENAI_TTS_VOICE_" + locale.replace(/-/g, "_") : null;
  return (key && normalizeOpenAiVoice(env[key])) ||
    normalizeOpenAiVoice(env.OPENAI_TTS_VOICE) || voiceDefaults.voice;
}

module.exports = {voiceDefaults, speechProvider, normalizeOpenAiVoice, defaultSpeechVoice};
