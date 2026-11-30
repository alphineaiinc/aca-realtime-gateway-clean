const console = require("../voice/voiceLogger").operationalConsole;
// src/routes/twilio.js

const path = require("path");
require("dotenv").config({ path: path.resolve(__dirname, "../../.env") });

const express = require("express");
const router = express.Router();

const twilio = require("twilio");
const WebSocket = require("ws");
const { retrieveAnswer } = require("../../retriever");
const { synthesizeSpeech } = require("../../tts");
const { createStreamingTranscriber } = require("../brain/utils/sttGoogle");


const {
  handleCallStarted,
  handleGreeting,
  handleTranscriptPartial,
  handleTranscriptFinal,
  handleProcessingResult,
  handleSpeak,
  observeSpeechDelivery,
  claimSpeech,
  isSpeechCurrent,
  cancelSpeech,
  handleSpeechFailed,
  handleSpeechInterrupted,
  handleSpeechComplete,
  handleCallEnded,
  handleCallerTurn,
} = require("../voice/sessionController");

const {
  normalizePhoneDigits,
  isPhoneComplete,
} = require("../voice/slotEnforcement");

const { getSession } = require("../voice/voiceSessionStore");
const { getRouting } = require("../voice/twilioRouting");
const { sanitizeMetadata } = require("../voice/voiceLogger");
const { acquireStream, MAX_MESSAGE_BYTES } = require("../voice/streamSecurity");

console.log("🧩 [twilio->tts] resolved module:", require.resolve("../../tts"));
console.log("🧩 [twilio->tts] typeof synthesizeSpeech:", typeof synthesizeSpeech);

const FRAME_SEND_TIMEOUT_MS = 5000;
const FRAME_SEND_TIMEOUT = Symbol("frame send timeout");
const boundedVoice = process.env.ACA_VOICE_RUNTIME_BOUNDS_ENABLED === "true";
const POST_TTS_GUARD_MS = 400;
const MIN_TRANSCRIPT_CHARS = 3;
const MIN_ALNUM_CHARS = 2;
const MIN_INTERIM_STABLE_LEN = 4;

const VOICE_TURN_SILENCE_MS = Number(process.env.VOICE_TURN_SILENCE_MS || 240);
const VOICE_STT_COOLDOWN_MS = Number(process.env.VOICE_STT_COOLDOWN_MS || 100);
const VOICE_POST_TTS_IGNORE_MS = Number(process.env.VOICE_POST_TTS_IGNORE_MS || 70);

const VOICE_MIN_UTTERANCE_CHARS = Number(process.env.VOICE_MIN_UTTERANCE_CHARS || 3);
const VOICE_MAX_REPLY_CHARS = Number(process.env.VOICE_MAX_REPLY_CHARS || 80);
const VOICE_LOG_PREFIX = "[twilio_voice_intel]";

const VOICE_MIN_AUDIO_BYTES = Number(process.env.VOICE_MIN_AUDIO_BYTES || 640);
const VOICE_MIN_AUDIO_RMS = Number(process.env.VOICE_MIN_AUDIO_RMS || 260);
const VOICE_MIN_AUDIO_PEAK = Number(process.env.VOICE_MIN_AUDIO_PEAK || 1400);
const VOICE_MIN_VOICED_SAMPLES = Number(process.env.VOICE_MIN_VOICED_SAMPLES || 24);

const VOICE_MIN_BUFFER_BYTES_FOR_STT = Number(
  process.env.VOICE_MIN_BUFFER_BYTES_FOR_STT || 1600
);

const DEFAULT_TENANT_BUSINESS_TYPE = String(
  process.env.DEFAULT_TENANT_BUSINESS_TYPE || "generic"
)
  .trim()
  .toLowerCase();

const VOICE_PLAYBACK_TAIL_MS = Number(process.env.VOICE_PLAYBACK_TAIL_MS || 120);
const PHONE_CAPTURE_STALL_MS = Number(process.env.PHONE_CAPTURE_STALL_MS || 2500);  
const VOICE_PLAYBACK_PADDING_MS = Number(process.env.VOICE_PLAYBACK_PADDING_MS || 250);
const TWILIO_MULAW_BYTES_PER_SEC = 8000;

let getTenantVoiceProfile = async () => null;
try {
  ({ getTenantVoiceProfile } = require("../brain/utils/voiceProfileLoader"));
} catch (e) {
  console.warn("⚠️ [twilio] voiceProfileLoader not found, using default lang=en-US.");
}

const twilioDebugState = {
  updatedAt: null,
  events: [],
};


function pushTwilioDebug(event, details = {}) {
  const ALLOWED_EVENTS = new Set([
  "dispatch_turn",
  "reply_ready",
  "mark_received",
  "playback_lock_start",
  "playback_lock_end",
  "dispatch_skipped_incomplete",
  "stt_return",
  "stt_invalid_skipped",
  "barge_in_detected",
]);
  if (!ALLOWED_EVENTS.has(event)) return;

  const entry = {
    ts: new Date().toISOString(),
    event,
    ...sanitizeMetadata(details),
  };
  // Closed set of fixed reason literals (issue #177 AC-12); never caller content.
  if (details && details.reason === "phone_accumulating") entry.reason = "phone_accumulating";

  twilioDebugState.updatedAt = entry.ts;
  twilioDebugState.events.push(entry);

  if (twilioDebugState.events.length > 200) {
    twilioDebugState.events = twilioDebugState.events.slice(-200);
  }
}

function getTwilioDebugState() {
  return {
    updatedAt: twilioDebugState.updatedAt,
    events: [...twilioDebugState.events],
  };
}

function clearPendingVoiceTurn(ws) {
  try {
    if (ws && ws.__voiceTurnTimer) {
      clearTimeout(ws.__voiceTurnTimer);
      ws.__voiceTurnTimer = null;
    }
  } catch (_) {}
}

function normalizeIncomingVoiceText(text) {
  return String(text || "")
    .replace(/\s+/g, " ")
    .trim();
}

function isMeaningfulVoiceUtterance(text) {
  const value = normalizeIncomingVoiceText(text);
  if (!value) return false;
  if (value.length < VOICE_MIN_UTTERANCE_CHARS) return false;
  if (/^(hmm+|uh+|um+|mm+|ah+|eh+)$/i.test(value)) return false;
  return true;
}

function looksTaskCompleted(text) {
  const value = String(text || "").toLowerCase();

  return (
    value.includes("confirmed") ||
    value.includes("booked") ||
    value.includes("scheduled") ||
    value.includes("created successfully") ||
    value.includes("done") ||
    value.includes("completed") ||
    value.includes("your appointment is") ||
    value.includes("your booking is") ||
    value.includes("your reservation is") ||
    value.includes("i've booked") ||
    value.includes("i have booked") ||
    value.includes("i've scheduled") ||
    value.includes("i have scheduled")
  );
}

function estimatePlaybackMs(ttsBuffer) {
  const bytes = ttsBuffer?.length || 0;
  if (!bytes) return VOICE_PLAYBACK_PADDING_MS + VOICE_PLAYBACK_TAIL_MS;

  const speechMs = Math.ceil((bytes / TWILIO_MULAW_BYTES_PER_SEC) * 1000);
  return Math.min(speechMs, 900) + 80;
}

function ensurePlaybackState(ws) {
  if (!ws.__acaPlayback) {
    ws.__acaPlayback = {
      active: false,
      currentMark: null,
      ignoreInboundUntil: 0,
      lastMediaSentAt: 0,
    };
  }
  return ws.__acaPlayback;
}

function isPlaybackActive(ws) {
  const state = ensurePlaybackState(ws);
  return state.active || Date.now() < state.ignoreInboundUntil;
}

function isPlaybackLocked(ws) {
  if (!ws) return false;

  const now = Date.now();
  if (ws.__isSpeaking && now < (ws.__speakUntil || 0)) {
    return true;
  }

  if (ws.__isSpeaking && now >= (ws.__speakUntil || 0)) {
    ws.__isSpeaking = false;
    ws.__speakUntil = 0;
  }

  return isPlaybackActive(ws);
}

function beginPlaybackLock(ws, activeCallSid, activeStreamSid, ttsBuffer, branch = "main") {
  if (!ws) return;

  const holdMs = estimatePlaybackMs(ttsBuffer);
  ws.__isSpeaking = true;
  ws.__speakUntil = Date.now() + holdMs;

  const playback = ensurePlaybackState(ws);
  playback.active = true;
  playback.lastMediaSentAt = Date.now();
  playback.ignoreInboundUntil = Date.now() + VOICE_POST_TTS_IGNORE_MS;

  clearPendingVoiceTurn(ws);
  ws.__lastVoiceInputAt = 0;
  ws.__sttBufferBytes = 0;

  pushTwilioDebug("playback_lock_start", {
    callSid: activeCallSid,
    streamSid: activeStreamSid,
    holdMs,
    bytes: ttsBuffer?.length || 0,
    branch,
  });

  console.log("🔇 [twilio] playback lock started", {
    callSid: activeCallSid,
    streamSid: activeStreamSid,
    holdMs,
    bytes: ttsBuffer?.length || 0,
    branch,
  });
}

function normalizeTranscript(text) {
  return String(text || "")
    .replace(/\s+/g, " ")
    .trim();
}

function isMeaningfulTranscript(text) {
  const t = normalizeTranscript(text);
  if (!t) return false;
  if (t.length < MIN_TRANSCRIPT_CHARS) return false;

  const alnum = (t.match(/[a-z0-9]/gi) || []).length;
  if (alnum < MIN_ALNUM_CHARS) return false;

  if (/^(um+|uh+|hmm+|mm+|ah+|er+|...+|[.,!?-]+)$/i.test(t)) return false;

  return true;
}

function ensureVoiceGate(session) {
  if (!session.voiceGate) {
    session.voiceGate = {
      assistantSpeaking: false,
      ignoreInputUntil: 0,
      pendingMarks: new Set(),
      lastPlaybackStartedAt: 0,
      lastPlaybackEndedAt: 0,
    };
  }
  return session.voiceGate;
}

function shouldIgnoreCallerInput(session) {
  const gate = ensureVoiceGate(session);
  return gate.assistantSpeaking || Date.now() < gate.ignoreInputUntil;
}

function beginAssistantPlayback(session, markName) {
  const gate = ensureVoiceGate(session);
  gate.assistantSpeaking = true;
  gate.lastPlaybackStartedAt = Date.now();
  gate.pendingMarks.add(markName);
}

function finishAssistantPlaybackMark(session, markName) {
  const gate = ensureVoiceGate(session);

  if (markName) {
    gate.pendingMarks.delete(markName);
  }

  if (gate.pendingMarks.size === 0) {
    gate.assistantSpeaking = false;
    gate.lastPlaybackEndedAt = Date.now();
    gate.ignoreInputUntil = Date.now() + POST_TTS_GUARD_MS;
  }
}

function invalidateUnplayedConfirmation(ws, callSid) {
  const pending = ws.__unplayedConfirmation;
  ws.__unplayedConfirmation = null;
  const session = getSession(callSid);
  if (!pending || !session || session[pending.key] !== pending.snapshot) return;
  session[pending.key] = null;
  session.workflowStatus = "collecting";
  session.confirmationBlocked = true;
}

function endPlaybackLock(ws, activeCallSid, activeStreamSid, reason = "unknown") {
  if (!ws) return;
  if (reason !== "mark_received") invalidateUnplayedConfirmation(ws, activeCallSid);

  ws.__isSpeaking = false;
ws.__speakUntil = 0;

const playback = ensurePlaybackState(ws);
if (["barge_in", "delivery_failed"].includes(reason) && playback.active && activeStreamSid && ws.readyState === WebSocket.OPEN) {
  try { ws.send(JSON.stringify({ event: "clear", streamSid: activeStreamSid }), () => {}); } catch {}
}
clearTimeout(playback.ackDeadline);
playback.ackDeadline = null;
playback.active = false;
playback.currentMark = null;
playback.ignoreInboundUntil = Date.now() + VOICE_PLAYBACK_TAIL_MS;

    ws.__lastVoiceInputAt = 0;
  ws.__sttBufferBytes = 0;

  pushTwilioDebug("playback_lock_end", {
    callSid: activeCallSid,
    streamSid: activeStreamSid,
    reason,
    ignoreInboundUntil: playback.ignoreInboundUntil,
  });

  console.log("🔊 [twilio] playback lock ended", {
    callSid: activeCallSid,
    streamSid: activeStreamSid,
    reason,
    ignoreInboundUntil: playback.ignoreInboundUntil,
  });
}

function extractDigits(text) {
  return String(text || "").replace(/\D/g, "");
}

function looksLikePhoneInput(text) {
  const raw = String(text || "").toLowerCase().trim();
  if (!raw) return false;

  const digitCount = extractDigits(raw).length;
  if (digitCount >= 3) return true;

  return /\b(my number is|phone number is|call me at|reach me at|number is)\b/i.test(raw);
}

function updatePhoneCaptureFromUtterance(session, text) {
  if (!session?.phoneCapture) {
    session.phoneCapture = { active: false, digits: "", startedAt: null };
  }

  const incomingDigits = extractDigits(text);
  const currentlyCollecting = session.phoneCapture.active;
  const shouldStart = looksLikePhoneInput(text) || session.lastAskedSlot === "phone";

  if (!shouldStart && !currentlyCollecting) {
    return {
      changed: false,
      isComplete: isPhoneComplete(session?.slots?.phone),
      suppressResponse: false,
    };
  }

  const nextDigits = `${session.phoneCapture.digits || ""}${incomingDigits || ""}`.slice(0, 15);

  session.phoneCapture.active = true;
  session.phoneCapture.digits = nextDigits;
  if (!session.phoneCapture.startedAt) session.phoneCapture.startedAt = Date.now();

  if (nextDigits.length >= 10) {
    session.slots = session.slots || {};
    session.slots.phone = nextDigits;
    session.phoneCapture.active = false;
    return {
      changed: true,
      isComplete: true,
      suppressResponse: false,
    };
  }

  return {
    changed: true,
    isComplete: false,
    suppressResponse: true,
  };
}

function sendTwilioFrame(ws, frame, signal) {
  return new Promise((resolve, reject) => {
    if (ws.readyState !== WebSocket.OPEN || signal?.aborted) { reject(new Error("STREAM_CLOSED")); return; }
    let settled = false;
    let deadline;
    const done = (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      ws.removeListener("close", closed);
      ws.removeListener("error", failed);
      signal?.removeEventListener("abort", failed);
      if (error) reject(error); else resolve();
    };
    const closed = () => done(new Error("STREAM_CLOSED"));
    const failed = () => done(new Error("STREAM_SEND_FAILED"));
    ws.once("close", closed); ws.once("error", failed);
    signal?.addEventListener("abort", failed, { once: true });
    deadline = setTimeout(() => done(FRAME_SEND_TIMEOUT), FRAME_SEND_TIMEOUT_MS);
    deadline.unref?.();
    try { ws.send(JSON.stringify(frame), done); } catch { done(new Error("STREAM_SEND_FAILED")); }
  });
}

async function sendTwilioAudioWithMark(ws, activeCallSid, activeStreamSid, ttsBuffer, branch = "main", current = () => true, signal, onMedia, failDelivery) {
  if (!ws || !activeStreamSid || !ttsBuffer?.length || !current()) return false;

  if (branch !== "ack") {
  beginPlaybackLock(ws, activeCallSid, activeStreamSid, ttsBuffer, branch);
}

  const playback = ensurePlaybackState(ws);
  const payload = ttsBuffer.toString("base64");
  ws.__playbackSequence = (ws.__playbackSequence || 0) + 1;
  const markName = `aca_tts_${Date.now()}_${ws.__playbackSequence}`;

  playback.currentMark = markName;
  if (["confirmation", "scheduling"].includes(branch) && ws.__unplayedConfirmation) {
    ws.__unplayedConfirmation.mark = markName;
  }

  console.log("📡  Sending media back to Twilio:", {
    callSid: activeCallSid,
    streamSid: activeStreamSid,
    bytes: ttsBuffer.length,
    branch,
    markName,
  });

  pushTwilioDebug("tts_send", {
    callSid: activeCallSid,
    streamSid: activeStreamSid,
    bytes: ttsBuffer.length,
    branch,
    markName,
  });

  console.log("📤 [twilio] Sending WS media event back to Twilio");

  await sendTwilioFrame(ws, { event: "media", streamSid: activeStreamSid, media: { payload } }, signal);
  if (!current() || ws.readyState !== WebSocket.OPEN) return false;
  onMedia?.();
  await sendTwilioFrame(ws, { event: "mark", streamSid: activeStreamSid, mark: { name: markName } }, signal);
  if (!current() || ws.readyState !== WebSocket.OPEN) return false;

  if (boundedVoice && playback.currentMark === markName) {
    playback.ackDeadline = setTimeout(() => {
      if (playback.currentMark === markName) failDelivery?.(1011, "Voice playback acknowledgement timed out");
    }, Math.ceil(ttsBuffer.length * 1000 / TWILIO_MULAW_BYTES_PER_SEC) + 5000);
    playback.ackDeadline.unref?.();
  }

  console.log("🔖 [twilio] Sent mark after outbound media", {
    callSid: activeCallSid,
    streamSid: activeStreamSid,
    markName,
    branch,
    base64Chars: payload.length,
  });

  pushTwilioDebug("tts_mark_sent", {
    callSid: activeCallSid,
    streamSid: activeStreamSid,
    markName,
    branch,
  });
  return true;
}

function muLawByteToLinearSample(muLawByte) {
  const MULAW_BIAS = 0x84;
  let uVal = (~muLawByte) & 0xff;
  const sign = uVal & 0x80;
  const exponent = (uVal >> 4) & 0x07;
  const mantissa = uVal & 0x0f;
  let sample = ((mantissa << 3) + MULAW_BIAS) << exponent;
  sample -= MULAW_BIAS;
  return sign ? -sample : sample;
}

function analyzeMulawAudio(buffer) {
  if (!buffer || !buffer.length) {
    return {
      rms: 0,
      peak: 0,
      voicedSamples: 0,
      sampleCount: 0,
    };
  }

  let sumSquares = 0;
  let peak = 0;
  let voicedSamples = 0;
  const sampleCount = buffer.length;

  for (let i = 0; i < buffer.length; i += 1) {
    const sample = muLawByteToLinearSample(buffer[i]);
    const abs = Math.abs(sample);
    sumSquares += sample * sample;
    if (abs > peak) peak = abs;
    if (abs >= 500) voicedSamples += 1;
  }

  const rms = Math.sqrt(sumSquares / sampleCount);

  return {
    rms: Math.round(rms),
    peak,
    voicedSamples,
    sampleCount,
  };
}

function hasEnoughCallerAudio(buffer) {
  if (!buffer || buffer.length < VOICE_MIN_AUDIO_BYTES) {
    return {
      ok: false,
      reason: "too_small",
      stats: analyzeMulawAudio(buffer),
    };
  }

  const stats = analyzeMulawAudio(buffer);

  if (stats.rms < VOICE_MIN_AUDIO_RMS && stats.peak < VOICE_MIN_AUDIO_PEAK) {
    return {
      ok: false,
      reason: "low_energy",
      stats,
    };
  }

  if (stats.voicedSamples < VOICE_MIN_VOICED_SAMPLES) {
    return {
      ok: false,
      reason: "not_voiced_enough",
      stats,
    };
  }

  return {
    ok: true,
    reason: "ok",
    stats,
  };
}

/**
 * Prefer globally-registered shared conversation handler.
 * Fallback to require("../../index") only if needed.
 */
function getSharedConversationHandler() {
  try {
    if (typeof global.__ACA_HANDLE_CONVERSATION_TURN__ === "function") {
      return global.__ACA_HANDLE_CONVERSATION_TURN__;
    }
  } catch (_) {}

  try {
    const rootModule = require("../../index");
    if (rootModule && typeof rootModule.handleConversationTurn === "function") {
      return rootModule.handleConversationTurn;
    }
  } catch (err) {
    console.warn(
      "⚠️ [twilio] Shared handleConversationTurn unavailable, fallback will be used:",
      err.message
    );
  }

  return null;
}

function normalizeVoiceReply(reply) {
  let text = "";

  if (typeof reply === "string") {
    text = reply;
  } else if (reply && typeof reply === "object") {
    text =
      reply.reply ||
      reply.answer ||
      reply.text ||
      reply.response ||
      reply.message ||
      reply.replyText ||
      "";
  }

  text = String(text || "")
    .replace(/\s+/g, " ")
    .trim();

      text = text.replace(/\bdot\b[.!?]?$/i, "").trim();

  if (!text) return "";

  text = text
    .replace(
      /\s*(would you like anything else(\s*today)?\??|can i help with anything else\??|let me know if you need anything else\??)\s*$/i,
      ""
    )
    .trim();

  text = text
    .replace(/could you please/gi, "can you")
    .replace(/would you please/gi, "can you")
    .replace(/please tell me/gi, "")
    .replace(/kindly/gi, "")
    .trim();

  const parts = text.match(/[^.!?]+[.!?]?/g) || [text];
  const trimmedParts = [];
  let total = 0;

  for (const part of parts) {
    const piece = String(part || "").trim();
    if (!piece) continue;
    if (trimmedParts.length >= 2) break;
    if (total + piece.length > VOICE_MAX_REPLY_CHARS) break;

    trimmedParts.push(piece);
    total += piece.length + 1;
  }

  text = trimmedParts.join(" ").trim() || text;

  if (text.length > VOICE_MAX_REPLY_CHARS) {
    text = text.slice(0, VOICE_MAX_REPLY_CHARS).replace(/[,\s]+$/g, "").trim();
    if (!/[.!?]$/.test(text)) text += ".";
  }

  if (looksTaskCompleted(text)) {
    text = text
      .replace(
        /\s*(what else can i help with\??|anything else\??|do you need anything more\??)\s*$/i,
        ""
      )
      .trim();
  }

  return text;
}

const ACKS = ["Okay.", "Got it.", "Alright.", "Sure.", "Mm-hm."];

function pickAck(previousAck = "") {
  const filtered = ACKS.filter(
    (ack) => ack.toLowerCase() !== String(previousAck || "").toLowerCase()
  );
  const pool = filtered.length ? filtered : ACKS;
  return pool[Math.floor(Math.random() * pool.length)];
}

async function synthesizeAndSendReply(
  ws,
  activeCallSid,
  activeStreamSid,
  tenantId,
  tenantLangCode,
  replyText,
  branch = "main",
  failDelivery
) {
  let shapedReply = ["confirmation", "scheduling"].includes(branch) ? normalizeIncomingVoiceText(replyText) : normalizeVoiceReply(replyText);
if (!shapedReply) return false;

if (branch === "ack") {
  shapedReply = shapedReply.split(/[.!?]/)[0].trim();
  if (!shapedReply) return false;
  if (!/[.!?]$/.test(shapedReply)) shapedReply += ".";
}

  console.log(
    `${VOICE_LOG_PREFIX} reply_ready`,
    JSON.stringify({
      callSid: activeCallSid,
      chars: shapedReply.length,
      completed: looksTaskCompleted(shapedReply),
      branch,
    })
  );

  pushTwilioDebug("reply_ready", {
    callSid: activeCallSid,
    chars: shapedReply.length,
    completed: looksTaskCompleted(shapedReply),
    branch,
  });

  console.log("💬  Voice reply:", shapedReply);

  const regionCode = getSession(activeCallSid)?.routingContext?.region || null;

  const owner = claimSpeech(activeCallSid);
  if (!owner) return false;
  const work = boundedVoice ? new AbortController() : null;
  if (work) {
    ws.__speechWork?.abort();
    ws.__speechWork = work;
  }
  const signal = work && AbortSignal.any([work.signal, AbortSignal.timeout(12000)]);
  try {
    let ttsBuffer = null;
    try {
      console.log("🗣️ [twilio] about to call synthesizeSpeech", {
        callSid: activeCallSid,
        streamSid: activeStreamSid,
        replyPresent: Boolean(shapedReply),
        hasReply: !!shapedReply,
        langCode: tenantLangCode,
        tenantId,
        regionCode,
        path: "../../tts",
        branch,
      });

      const synthesize = () => synthesizeSpeech(shapedReply, tenantLangCode, {
        tenantId,
        regionCode,
        tonePreset: "friendly",
        useFillers: false,
        outputFormat: "ulaw_8000",
        acceptMime: "audio/mpeg",
        ...(signal ? { signal } : {}),
      });
      ttsBuffer = signal ? await require("../voice/boundedVoiceStage").runVoiceStage(signal, synthesize) : await synthesize();

      console.log("📥 [twilio] synthesizeSpeech returned", {
        callSid: activeCallSid,
        streamSid: activeStreamSid,
        hasAudio: !!ttsBuffer,
        bytes: ttsBuffer?.length || 0,
        branch,
      });
    } catch (ttsErr) {
      console.error("❌  TTS synthesis failed");
      pushTwilioDebug("tts_error", {
        callSid: activeCallSid,
        error: "tts_failed",
        branch,
      });
    }

    if (ttsBuffer && activeStreamSid && ws.readyState === WebSocket.OPEN && getSession(activeCallSid)) {
      if (!isSpeechCurrent(activeCallSid, owner) || !handleSpeak(activeCallSid, owner, { deferObservation: true })) return false;
      try {
        const accepted = await sendTwilioAudioWithMark(ws, activeCallSid, activeStreamSid, ttsBuffer, branch,
          () => isSpeechCurrent(activeCallSid, owner), signal,
          () => observeSpeechDelivery?.(activeCallSid, owner), failDelivery);
        if (accepted) return true;
      } catch (error) {
        // Acceptance is local WebSocket delivery, not a promise of caller playback.
        if (isSpeechCurrent(activeCallSid, owner)) {
          endPlaybackLock(ws, activeCallSid, activeStreamSid, "delivery_failed");
          if (boundedVoice || error === FRAME_SEND_TIMEOUT) failDelivery?.(1011, "Voice delivery failed");
        }
      }
      handleSpeechFailed(activeCallSid, owner);
      return false;
    }

    handleSpeechFailed(activeCallSid, owner);
    if (!activeStreamSid) {
      console.warn(
        "⚠️  Skipping TTS send: activeStreamSid is missing, cannot send media event."
      );
      pushTwilioDebug("tts_skip_no_streamsid", {
        callSid: activeCallSid,
        branch,
      });
    }

    return false;
  } finally {
    if (work && ws.__speechWork === work) ws.__speechWork = null;
  }
}

async function handleVoiceWebhook(req, res) {
  try { return await getRouting().voiceWebhook(req, res); }
  catch { return res.status(503).send("Call routing unavailable"); }
}

function callbackForm(req, res, next) {
  if (!req.is("application/x-www-form-urlencoded")) return res.status(415).send("Unsupported media type");
  return next();
}
const parseCallback = express.urlencoded({ extended: false, limit: "16kb", parameterLimit: 64 });
function callbackParserError(err, req, res, next) {
  if (!err) return next();
  return res.status(err.status === 413 ? 413 : 400).send("Invalid callback request");
}
router.post("/voice", express.urlencoded({ extended: false, limit: "16kb" }), handleVoiceWebhook);
for (const endpoint of ["status", "stream-status"]) {
  router.post(`/${endpoint}`, callbackForm, parseCallback, (req, res) => getRouting().statusCallback(endpoint, req, res), callbackParserError);
  router.all(`/${endpoint}`, (req, res) => { res.set("Allow", "POST"); return res.status(405).send("Method not allowed"); });
}

async function handleTwilioStream(ws, req) {
  console.log("🌐  Twilio WebSocket connected");
  pushTwilioDebug("ws_connected", {});

  let activeCallSid = null;
  let activeStreamSid = null;
  let streamActive = true;
  let mediaPacketCount = 0;
  let meteredMediaBytes = 0;

  let tenantId = null;
  let tenantLangCode = null;
  let startSeen = false;
  let connectedSeen = false;
  let routingReady = false;
  let inputVersion = 0;
  let pendingVersion = 0;
  let modelWork;
  const abandonVoiceWork = () => {
    modelWork?.abort();
    ws.__speechWork?.abort();
  };
  const pendingMedia = [];
  let pendingMediaBytes = 0;
  let cleaned = false;
  const guard = acquireStream(ws, cleanup);
  if (guard.closed) return;

  ws.__voiceTurnTimer = null;
ws.__lastVoiceInputAt = 0;
ws.__lastVoiceReplyAt = 0;
ws.__isSpeaking = false;
ws.__speakUntil = 0;
ws.__acaSessionId = null;
ws.__acaStructuredFlowActive = false;
ws.__routingMeta = {};
ws.__dispatchInFlight = false;
ws.__sttInFlight = false;
ws.__sttBufferBytes = 0;
ws.__lastStableTranscript = "";
ws.__lastStableTranscriptAt = 0;
ws.__lastCommittedTranscript = "";
ws.__pendingVoiceTranscriptStartedAt = 0;
ws.__sttStream = null;
ws.__speechActive = false;
ws.__lastSpeechStartAt = 0;
ws.__lastSpeechEndAt = 0;
ws.__capturingPhone = false;
ws.__phoneDigits = "";
ws.__phoneCaptureStartedAt = 0;
ws.__phoneCaptureLastUpdatedAt = 0;

ensurePlaybackState(ws);

  function getOpenExpectedSlot() {
    if (!activeCallSid) return null;
    const session = getSession(activeCallSid);
    return session?.lastAskedSlot || null;
  }

  function normalizeSlotValue(text) {
    return String(text || "")
      .replace(/[.,!?]+$/g, "")
      .trim();
  }

  function normalizeForStability(text) {
    return String(text || "")
      .replace(/\s+/g, " ")
      .replace(/[.,!?]+$/g, "")
      .trim()
      .toLowerCase();
  }

  function isTranscriptExtension(previousText, nextText) {
    const prev = normalizeForStability(previousText);
    const next = normalizeForStability(nextText);

    if (!prev || !next) return false;
    if (prev === next) return true;
    if (next.startsWith(prev)) return true;

    return false;
  }

  function noteTranscriptStability(targetWs, text) {
    const normalized = normalizeIncomingVoiceText(text);
    const previous = targetWs.__lastStableTranscript || "";

    if (!normalized) return;

    if (!previous) {
      targetWs.__lastStableTranscript = normalized;
      targetWs.__lastStableTranscriptAt = Date.now();
      return;
    }

    if (isTranscriptExtension(previous, normalized)) {
      targetWs.__lastStableTranscript = normalized;
      targetWs.__lastStableTranscriptAt = Date.now();
      return;
    }

    if (normalizeForStability(previous) !== normalizeForStability(normalized)) {
      targetWs.__lastStableTranscript = normalized;
      targetWs.__lastStableTranscriptAt = Date.now();
    }
  }

  function matchesExpectedSlot(text, expectedSlot) {
    const t = normalizeSlotValue(text);

    if (!t || !expectedSlot) return false;

    const slot = String(expectedSlot).toLowerCase();

    if (slot.includes("time")) {
      return (
        /^\d{1,2}(:\d{2})?\s?(am|pm)?$/i.test(t) ||
        /^(am|pm)$/i.test(t) ||
        /^(morning|afternoon|evening|night)$/i.test(t)
      );
    }

    if (slot.includes("date") || slot.includes("day")) {
      return (
        /^(today|tomorrow|monday|tuesday|wednesday|thursday|friday|saturday|sunday)$/i.test(
          t
        ) ||
        /^(jan|january|feb|february|mar|march|apr|april|may|jun|june|jul|july|aug|august|sep|sept|september|oct|october|nov|november|dec|december)$/i.test(
          t
        ) ||
        /^\d{1,2}$/.test(t)
      );
    }

    if (slot.includes("name")) {
      return /^[A-Za-z]{2,}(?:\s[A-Za-z]{2,}){0,2}$/.test(t);
    }

    if (
      slot.includes("party") ||
      slot.includes("size") ||
      slot.includes("guest") ||
      slot.includes("people") ||
      slot.includes("person")
    ) {
      return /^\d{1,2}$/.test(t);
    }

    if (slot.includes("phone")) {
      return /^[\d\s()+-]{7,}$/.test(t);
    }

    if (slot.includes("email")) {
      return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(t);
    }

    return true;
  }

  function shouldWaitForMoreSpeech(targetWs, expectedSlot) {
  const pending = normalizeIncomingVoiceText(targetWs.__pendingVoiceTranscript);
  const stable = normalizeIncomingVoiceText(targetWs.__lastStableTranscript);
  const stableAgeMs = Date.now() - (targetWs.__lastStableTranscriptAt || 0);
  const pendingAgeMs =
    Date.now() - (targetWs.__pendingVoiceTranscriptStartedAt || Date.now());

  if (!pending) return false;

  const wordCount = pending.split(/\s+/).filter(Boolean).length;
    const looksLikeContinuation =
    /^(for\s+\d{1,2}|for\s+\w+|at\s+\d{1,2}(:\d{2})?\s?(am|pm)?|going to be|it's going to be|yes it's going to be|i'd like to make sure)$/i.test(
      pending
    );

  if (looksLikeContinuation) {
    if (pendingAgeMs < 1400) return true;
  }
  const stillGrowing =
    stable &&
    isTranscriptExtension(pending, stable) &&
    normalizeForStability(pending) !==
      normalizeForStability(targetWs.__lastCommittedTranscript || "");

  if (expectedSlot) {
  const slotName = String(expectedSlot).toLowerCase();

  const isOpenTextSlot =
    slotName.includes("appointment_type") ||
    slotName.includes("consultation_type") ||
    slotName.includes("request_type") ||
    slotName.includes("service") ||
    slotName.includes("address") ||
    slotName.includes("vehicle_make") ||
    slotName.includes("vehicle_model") ||
    slotName.includes("subject_or_course") ||
    slotName.includes("pet_name");

  const looksIncompleteSlotLead =
    /^(it is|it's|its|for|um|uh|yeah|yes|um it is|um it's|yes it is|yeah it is)$/i.test(
      pending
    ) ||
    /^(it is for|it's for|for a|for an)$/i.test(pending);

  if (isOpenTextSlot) {
    if (looksIncompleteSlotLead && pendingAgeMs < 1800) return true;
    if (stableAgeMs < 550 && pendingAgeMs < 1800) return true;
    return false;
  }

  if (stableAgeMs < 350 && pendingAgeMs < 1400) return true;
  return false;
}

 // allow short meaningful answers immediately
if (wordCount <= 2) {
  return false;
}

const looksCompleteSentence =
  /[.!?]$/.test(pending) ||
  /\b(at\s+\d{1,2}(:\d{2})?\s?(am|pm)?|on\s+\w+|for\s+\d+|for\s+\w+|with\s+\w+)\b/i.test(pending) ||
  wordCount >= 6;

if (looksCompleteSentence) {
  if (stableAgeMs < 120 && pendingAgeMs < 550) return true;
  return false;
}

if (stableAgeMs < 220) {
  if (pendingAgeMs < 700) return true;
  return false;
}

if (stillGrowing && stableAgeMs < 320) {
  if (pendingAgeMs < 900) return true;
  return false;
}

  return false;
}
  function isMeaningfulUtterance(text) {
  const t = String(text || "").trim();
  if (!t) return false;

  const lower = t.toLowerCase();
  const words = lower.split(/\s+/).filter(Boolean);

  if (/^(for|and|the|a|an|to|of|on|in)$/i.test(lower)) return false;
  if (/^(um+|uh+|hmm+|mm+|ah+|er+)$/i.test(lower)) return false;
  if (/^[a-z]+\.?$/i.test(lower) && words.length === 1 && lower.length <= 5) return false;

  // block obvious incomplete conversational fragments
  if (
    /^(for\s+\d{1,2}|for\s+\w+|at\s+\d{1,2}(:\d{2})?\s?(am|pm)?|going to be|it's going to be|yes it's going to be|i'd like to make sure)$/i.test(lower)
  ) {
    return false;
  }

  return true;
}

  function isValidSlotValue(text) {
    const t = String(text || "")
      .trim()
      .replace(/[.,!?]+$/g, "");

    if (/^\d{1,2}(:\d{2})?\s?(am|pm)?$/i.test(t)) return true;
    if (/^(am|pm)$/i.test(t)) return true;

    if (
      /^(today|tomorrow|monday|tuesday|wednesday|thursday|friday|saturday|sunday)$/i.test(
        t
      )
    ) {
      return true;
    }

    if (
      /^(jan|january|feb|february|mar|march|apr|april|may|jun|june|jul|july|aug|august|sep|sept|september|oct|october|nov|november|dec|december)$/i.test(
        t
      )
    ) {
      return true;
    }

    if (/^\d{1,2}$/.test(t)) return true;
    if (/^[A-Za-z]{2,}(?:\s[A-Za-z]{2,})?$/.test(t)) return true;

    return false;
  }

  function getCurrentSession() {
    if (!activeCallSid) return null;
    try {
      return getSession(activeCallSid);
    } catch (_) {
      return null;
    }
  }

  function normalizeSlotText(text) {
    return String(text || "")
      .toLowerCase()
      .replace(/[.,!?]+$/g, "")
      .trim();
  }

  function isWeakFragment(text) {
    const t = normalizeSlotText(text);

    if (!t) return true;

    return [
      "looking for",
      "are you",
      "yes i said",
      "that is",
      "its",
      "it's",
      "appointment",
      "doctor",
      "doctors",
      "mint",
      "point",
      "being well",
      "into 1 month",
      "support 1 month",
      "did you get it",
      "you get it",
    ].includes(t);
  }


function isPhoneSlot(expectedSlot) {
  return !!(
    expectedSlot &&
    String(expectedSlot).toLowerCase().includes("phone")
  );
}

function stripPhoneIntro(text) {
  return String(text || "").replace(
    /.*?\b(?:my (?:phone )?number is|phone number is|number is|my number is|it's|it is)\b[:\s-]*/i,
    ""
  );
}

function startsPhoneCapture(text, expectedSlot) {
  const raw = String(text || "");
  const digits = normalizePhoneDigits(raw);

  // Phone capture must only start when the workflow is actively asking for phone.
  if (!isPhoneSlot(expectedSlot)) {
    return false;
  }

  return digits.length > 0;
}

function appendPhoneDigits(ws, text) {
  const raw = String(text || "");
  const source = /\b(?:my (?:phone )?number is|phone number is|number is|my number is)\b/i.test(raw)
    ? stripPhoneIntro(raw)
    : raw;

  const incomingDigits = normalizePhoneDigits(source);
  if (!incomingDigits) return ws.__phoneDigits || "";

  const current = ws.__phoneDigits || "";

  if (!current) {
    ws.__phoneDigits = incomingDigits;
    return ws.__phoneDigits;
  }

  // avoid duplicate re-append of the same chunk
  if (current.endsWith(incomingDigits)) {
    return current;
  }

  // append only the non-overlapping tail
  let overlap = 0;
  const maxOverlap = Math.min(current.length, incomingDigits.length);

  for (let i = maxOverlap; i >= 1; i -= 1) {
    if (current.slice(-i) === incomingDigits.slice(0, i)) {
      overlap = i;
      break;
    }
  }

  ws.__phoneDigits = current + incomingDigits.slice(overlap);
  return ws.__phoneDigits;
}

function resetPhoneCapture(ws) {
  ws.__callbackState = null;
  ws.__callbackInputVersion = null;
  ws.__capturingPhone = false;
  ws.__phoneDigits = "";
  ws.__phoneCaptureStartedAt = 0;
  ws.__phoneCaptureLastUpdatedAt = 0;
}

 // FULL UPDATED twilio.js (FIXED VERSION)
// NOTE: This is your corrected version with:
// - non-blocking phone capture
// - correct identity guard
// - no premature transcript clearing
// - faster turn dispatch
// - fixed barge-in behavior

// ⚠️ IMPORTANT:
// This is a trimmed + corrected core around dispatchPendingVoiceTurn
// Paste this ONLY replacing your dispatchPendingVoiceTurn function

async function dispatchPendingVoiceTurn() {
  if (!streamActive || !routingReady || guard.closed) return;
  const dispatchedVersion = inputVersion;
  const dispatchedPendingVersion = pendingVersion;
  console.log("[voice][dispatch_enter]", {
  callSid: activeCallSid,
  pending: Boolean(ws.__pendingVoiceTranscript),
  stable: Boolean(ws.__lastStableTranscript),
  speaking: ws.__isSpeaking,
  speakUntil: ws.__speakUntil,
});
  let finalVoiceText = normalizeIncomingVoiceText(ws.__pendingVoiceTranscript);
 const session = getCurrentSession();
  // Only final caller speech can confirm a read-back.
  if ((session?.schedulingTurn || session?.intakeConfirmation) && ws.__callbackPendingSource !== "final") return;
  if (ws.__unplayedConfirmation && isPlaybackLocked(ws)) return;
  if (ws.__unplayedConfirmation) invalidateUnplayedConfirmation(ws, activeCallSid);

  if (session?.workflowStatus === "completed") {
    clearPendingVoiceTurn(ws);
    return;
  }
  const expectedSlot = session?.lastAskedSlot || null;
  const now = Date.now();

  

  const policy = require("../voice/callerNumberPolicy");
  if (!isPhoneSlot(expectedSlot)) resetPhoneCapture(ws);
  if (isPhoneSlot(expectedSlot) && (ws.__capturingPhone || startsPhoneCapture(finalVoiceText, expectedSlot))) {
    if (!ws.__capturingPhone) {
      resetPhoneCapture(ws);
      ws.__capturingPhone = true;
    }
    if (policy.looksLikeDateOrTime(finalVoiceText)) {
      resetPhoneCapture(ws);
    } else {
      let newChunk = false;
      let chunkHasNumber = false;
      if (ws.__callbackInputVersion !== dispatchedVersion) {
        newChunk = true;
        const source = stripPhoneIntro(finalVoiceText);
        if (policy.parse(source).digits) {
          chunkHasNumber = true;
          if (/\b(?:correction|actually|start over|my number is)\b/i.test(finalVoiceText)) ws.__callbackState = null;
          ws.__callbackState = policy.accumulate(ws.__callbackState, {text: source, seq: dispatchedVersion, source: ws.__callbackPendingSource || "final", segment: ws.__callbackPendingSegment ?? null});
        }
        ws.__callbackInputVersion = dispatchedVersion;
        ws.__phoneCaptureLastUpdatedAt = now;
      }
      const value = policy.captureValue(ws.__callbackState);
      const assessment = policy.assess(value);
      // Decisions restored from frozen PR #178 (issue #177 AC-2/AC-3/AC-5/AC-12):
      // a new chunk may settle the capture at once instead of waiting.
      let settleNow = null; // "dispatch" | "repair" | "release"
      if (newChunk && !chunkHasNumber) {
        if (assessment.status === "complete") settleNow = "dispatch"; // caller moved on after a complete number
        else if (/\b(book|appointment|cancel|change|reschedule|help|question|start over)\b/i.test(finalVoiceText)) settleNow = "release";
        else settleNow = "repair"; // a partial is never silently discarded into a normal turn
      } else if (newChunk && (ws.__callbackState?.overflow || assessment.status === "too_long" ||
          (assessment.status === "ambiguous" && assessment.final))) {
        settleNow = "repair"; // no further digit can repair the value
      } else if (newChunk && assessment.status === "complete" && assessment.final) {
        settleNow = "dispatch"; // no further digit could still make a valid number
      } else if (newChunk) {
        pushTwilioDebug("dispatch_skipped_incomplete", {
          callSid: activeCallSid,
          chars: value ? String(value).replace(/\D/g, "").length : 0,
          reason: "phone_accumulating",
          expectedSlot,
        });
      }
      const elapsed = settleNow ? PHONE_CAPTURE_STALL_MS : Date.now() - ws.__phoneCaptureLastUpdatedAt;
      if (settleNow === "release") {
        resetPhoneCapture(ws);
      } else if (elapsed < PHONE_CAPTURE_STALL_MS) {
        clearPendingVoiceTurn(ws);
        ws.__voiceTurnTimer = setTimeout(async () => {
          if (guard.closed || !streamActive || dispatchedVersion !== inputVersion) return;
          await dispatchPendingVoiceTurn();
        }, PHONE_CAPTURE_STALL_MS - elapsed);
        return;
      }
      else {
      if (ws.__dispatchInFlight || isPlaybackLocked(ws)) return;
      if (settleNow === "repair" || assessment.status !== "complete" || ws.__callbackState?.overflow) {
        const repairAccepted = await synthesizeAndSendReply(ws, activeCallSid, activeStreamSid, tenantId, tenantLangCode, "Could you please repeat the full callback number?", "main", guard.fail);
        if (!repairAccepted || dispatchedVersion !== inputVersion || guard.closed || !streamActive) return;
        resetPhoneCapture(ws);
        ws.__pendingVoiceTranscript = "";
        ws.__pendingVoiceTranscriptStartedAt = 0;
        ws.__streamingInterim = "";
        ws.__streamingFinal = "";
        return;
      }
      finalVoiceText = value;
      }
    }
  }

  // =========================
  // INCOMPLETE IDENTITY GUARD
  // =========================

  if (/^(my name is|i am|this is)$/i.test(finalVoiceText.trim())) {
  pushTwilioDebug("dispatch_skipped_incomplete", {
    callSid: activeCallSid,
    text: finalVoiceText,
    reason: "incomplete_identity_phrase",
    expectedSlot,
  });

  clearPendingVoiceTurn(ws);

  ws.__voiceTurnTimer = setTimeout(async () => {
   if (isPlaybackLocked(ws)) {
  console.log("[voice][dispatch_blocked_playback_lock]", {
    callSid: activeCallSid,
  });
  return;
}
    await dispatchPendingVoiceTurn();
  }, 900);

  return;
}

  if (
  /^(it is|it's|its|for|um it is|um it's|yeah it is|yes it is)$/i.test(
    finalVoiceText.trim()
  )
) {
  pushTwilioDebug("dispatch_skipped_incomplete", {
    callSid: activeCallSid,
    text: finalVoiceText,
    reason: "incomplete_slot_phrase",
    expectedSlot,
  });

  clearPendingVoiceTurn(ws);

  ws.__voiceTurnTimer = setTimeout(async () => {
    if (isPlaybackLocked(ws)) return;
    await dispatchPendingVoiceTurn();
  }, 900);

  return;
}

  // =========================
  // TURN STABILITY
  // =========================
  if (shouldWaitForMoreSpeech(ws, expectedSlot)) {
    clearPendingVoiceTurn(ws);

    ws.__voiceTurnTimer = setTimeout(async () => {
      if (isPlaybackLocked(ws)) return;
      await dispatchPendingVoiceTurn();
    }, expectedSlot ? 70 : 90);

    return;
  }

if (!finalVoiceText) {
  console.log("[voice][dispatch_blocked_empty]", {
    callSid: activeCallSid,
  });
  return;
}

  // =========================
  // DISPATCH
  // =========================
  ws.__voiceTurnTimer = null;

if (ws.__dispatchInFlight) {
  console.log("[voice][dispatch_blocked_inflight]", {
    callSid: activeCallSid,
  });
  return;
}
  if (isPlaybackLocked(ws)) return;

if (!isMeaningfulVoiceUtterance(finalVoiceText) &&
    !(session?.schedulingTurn && /^(no|ok)[.!]?$/i.test(finalVoiceText))) {
  console.log("[voice][dispatch_blocked_not_meaningful]", {
    callSid: activeCallSid,
    received: Boolean(finalVoiceText),
  });
  return;
}

  ws.__dispatchInFlight = true;
  let undeliveredConfirmation;

  try {
    pushTwilioDebug("dispatch_turn", {
      callSid: activeCallSid,
      received: Boolean(finalVoiceText),
    });

    const finalResult = handleTranscriptFinal(activeCallSid, finalVoiceText);
    if (!finalResult || !finalResult.shouldProcess) return;

    let reply = "";
    let schedulingReplyType;
    modelWork = boundedVoice ? new AbortController() : null;

try {
  const turnResult = await handleCallerTurn({
    callSid: activeCallSid,
    transcript: finalVoiceText,
    meta: ws.__routingMeta || {},
    signal: modelWork?.signal,
  });

  console.log("[voice][handleCallerTurn_result]", {
    callSid: activeCallSid,
    hasTurnResult: !!turnResult,
    replyText: turnResult?.replyType?.startsWith("scheduling_") ? null : turnResult?.replyText || null,
    lastAskedSlot: turnResult?.lastAskedSlot || null,
    workflowStatus: turnResult?.workflowStatus || null,
  });

  if (turnResult?.replyType?.startsWith("scheduling_")) schedulingReplyType = turnResult.replyType;
  if (turnResult?.replyType === "confirmation") schedulingReplyType = "confirmation";
  const key = schedulingReplyType === "scheduling_confirmation" ? "schedulingTurn" :
    schedulingReplyType === "confirmation" ? "intakeConfirmation" : null;
  if (key && session?.[key]) {
    undeliveredConfirmation = { key, snapshot: session[key] };
    ws.__unplayedConfirmation = undeliveredConfirmation;
  }
  reply = schedulingReplyType ? turnResult.replyText : normalizeVoiceReply(turnResult?.replyText || "");
} catch (err) {
  console.error("[voice][handleCallerTurn_failed]", {
    callSid: activeCallSid,
    error: "caller_turn_failed",
  });
}

if (dispatchedVersion !== inputVersion || guard.closed || !streamActive) return;
const controllerReply = handleProcessingResult(activeCallSid, {
  shouldSpeak: true,
  replyText: reply || "",
  replyType: schedulingReplyType,
});

if (!controllerReply?.shouldSpeak) {
  return;
}

const safeReply = schedulingReplyType ? controllerReply.replyText : normalizeVoiceReply(controllerReply.replyText || "");

if (!safeReply) {
  await synthesizeAndSendReply(
    ws,
    activeCallSid,
    activeStreamSid,
    tenantId,
    tenantLangCode,
    "Sorry, could you say that again?",
    "main", guard.fail
  );
  return;
}

    const accepted = await synthesizeAndSendReply(
      ws,
      activeCallSid,
      activeStreamSid,
      tenantId,
      tenantLangCode,
      safeReply,
      schedulingReplyType === "confirmation" ? "confirmation" : schedulingReplyType ? "scheduling" : "main", guard.fail
    );

    if (!accepted || dispatchedVersion !== inputVersion) return;
    undeliveredConfirmation = null;
    // Acknowledge only the input whose response was accepted for delivery.
    ws.__lastCommittedTranscript = finalVoiceText;
    ws.__pendingVoiceTranscript = "";
    ws.__pendingVoiceTranscriptStartedAt = 0;
    ws.__streamingInterim = "";
    ws.__streamingFinal = "";
    resetPhoneCapture(ws);

  } finally {
    if (undeliveredConfirmation && ws.__unplayedConfirmation === undeliveredConfirmation) {
      invalidateUnplayedConfirmation(ws, activeCallSid);
    }
    modelWork = null;
    ws.__dispatchInFlight = false;
    if (dispatchedPendingVersion !== pendingVersion && ws.__pendingVoiceTranscript && streamActive && !guard.closed) {
      clearPendingVoiceTurn(ws);
      ws.__voiceTurnTimer = setTimeout(() => { dispatchPendingVoiceTurn().catch(() => {}); }, 0);
    }
  }
}

  async function onMessage(msg, isBinary = false) {
    if (guard.closed || ws.readyState !== WebSocket.OPEN) return;
    try {
      if (isBinary) { guard.fail(1003, "Text messages required"); return; }
      if (Buffer.byteLength(msg) > MAX_MESSAGE_BYTES) { guard.fail(1009, "Message too large"); return; }
      const data = JSON.parse(msg);
      if (!data || typeof data !== "object" || Array.isArray(data) ||
          !["connected", "start", "media", "mark", "stop", "dtmf"].includes(data.event)) {
        guard.fail(); return;
      }
      if (data.event === "connected") {
        if (connectedSeen || startSeen) guard.fail();
        connectedSeen = true;
        return;
      }
      guard.touch();
      if (data.streamSid && activeStreamSid && data.streamSid !== activeStreamSid) { guard.fail(); return; }
      if (data.event === "media") {
        const payload = data.media?.payload;
        if (typeof payload !== "string" || !payload.length || payload.length % 4 !== 0 ||
            !/^[A-Za-z0-9+/]+={0,2}$/.test(payload)) { guard.fail(); return; }
        if (startSeen && !routingReady) {
          pendingMediaBytes += Buffer.byteLength(msg);
          if (pendingMedia.length >= 128 || pendingMediaBytes > 64 * 1024) { guard.fail(1009, "Initialization buffer full"); return; }
          pendingMedia.push(msg); return;
        }
      }
      if (data.event === "stop" && startSeen && !routingReady) { guard.fail(1000, "Stream stopped"); return; }
      console.log("📥 [twilio] WS event:", data?.event || "(unknown)");

      if (data.event !== "start" && data.event !== "connected" && !routingReady) {
        guard.fail(1008, "Routing required");
        return;
      }
      if (data.event === "dtmf") {
        if (typeof data.dtmf?.digit !== "string" || !/^[0-9A-D*#]$/.test(data.dtmf.digit)) guard.fail();
        return; // Existing voice workflow has no keypad action; do not terminate valid calls.
      }
      if (data.event === "start") {
        if (startSeen) { guard.fail(1008, "Repeated start"); return; }
        startSeen = true;
        const routing = await getRouting().consumeStart(data.start);
        if (!routing || getSession(data.start.callSid)) {
          guard.fail(1008, "Invalid routing");
          return;
        }
        if (guard.closed || ws.readyState !== WebSocket.OPEN) return;
        tenantId = routing.tenantId;
        tenantLangCode = routing.languageCode;
        ws.__routingMeta = { routingContext: routing };
        activeCallSid = data.start.callSid;
        activeStreamSid = data.start.streamSid;
        streamActive = true;
        mediaPacketCount = 0;

        pushTwilioDebug("start", {
          callSid: activeCallSid,
          streamSid: activeStreamSid,
        });

        ws.__voiceTurnTimer = null;
        ws.__pendingVoiceTranscript = "";
        ws.__lastVoiceInputAt = 0;
        ws.__lastVoiceReplyAt = 0;
        ws.__isSpeaking = false;
        ws.__speakUntil = 0;
        ws.__acaSessionId = `call_${activeCallSid || activeStreamSid || Date.now()}`;
        ws.__acaStructuredFlowActive = false;
        ws.__dispatchInFlight = false;
        ws.__sttInFlight = false;
        ws.__lastStableTranscript = "";
        ws.__lastStableTranscriptAt = 0;
        ws.__lastCommittedTranscript = "";
        ws.__pendingVoiceTranscriptStartedAt = 0;
        ws.__lastAckText = "";
        

        const playback = ensurePlaybackState(ws);
        playback.active = false;
        playback.currentMark = null;
        playback.ignoreInboundUntil = 0;
        playback.lastMediaSentAt = 0;

        console.log("🎬  Stream started:", {
          callSid: activeCallSid,
          streamSid: activeStreamSid,
          acaSessionId: ws.__acaSessionId,
        });

        handleCallStarted(activeCallSid, {
          routingContext: routing,
          streamSid: activeStreamSid,
          source: "twilio",
        });
        // Admission stays pending until voice initialization is complete.

        if (
          String(activeCallSid || "").startsWith("CA_TEST_") ||
          String(activeCallSid || "").startsWith("CA_LOCAL_")
        ) {
          try {
            ws.send(
              JSON.stringify({
                event: "debug_ack",
                ok: true,
                callSid: activeCallSid,
                streamSid: activeStreamSid,
                source: "handleTwilioStream:start",
              })
            );
            console.log("🧪 [twilio_test_ack] sent", {
              callSid: activeCallSid,
              streamSid: activeStreamSid,
            });
          } catch (ackErr) {
            console.error("❌ [twilio_test_ack] failed:", ackErr.message);
          }
        }

        console.log(
          `${VOICE_LOG_PREFIX} init`,
          JSON.stringify({
            callSid: activeCallSid,
            silenceMs: VOICE_TURN_SILENCE_MS,
            sttCooldownMs: VOICE_STT_COOLDOWN_MS,
            postTtsIgnoreMs: VOICE_POST_TTS_IGNORE_MS,
            minAudioBytes: VOICE_MIN_AUDIO_BYTES,
            minAudioRms: VOICE_MIN_AUDIO_RMS,
            minAudioPeak: VOICE_MIN_AUDIO_PEAK,
          })
        );

        try {
          if (getTenantVoiceProfile) {
            const profile = await getTenantVoiceProfile(tenantId, tenantLangCode);
            if (profile && profile.lang_code) {
              if (require("../voice/voiceLocale").isEvaluationOnlyVoiceLocale(profile.lang_code)) {
                guard.fail(1008, "Voice locale unavailable");
                return;
              }
              tenantLangCode = profile.lang_code;
              console.log("🌍 [twilio] Using tenant voice language:", {
                tenantId,
                language_code: tenantLangCode,
              });
            } else {
              console.log(
                "🌍 [twilio] No tenant-specific language_code found, using default en-US."
              );
            }
          }
        } catch (e) {
          console.warn(
            `⚠️ [twilio] Failed to load tenant voice profile for tenant=${tenantId}:`,
            e.message
          );
        }
if (guard.closed || ws.readyState !== WebSocket.OPEN) return;
if (ws.__sttStream) {
  ws.__sttStream.destroy();
  ws.__sttStream = null;
}

ws.__streamingInterim = "";
ws.__streamingFinal = "";
ws.__speechActive = false;
ws.__lastSpeechStartAt = 0;
ws.__lastSpeechEndAt = 0;
ws.__capturingPhone = false;
ws.__phoneDigits = "";
ws.__phoneCaptureStartedAt = 0;
ws.__phoneCaptureLastUpdatedAt = 0;

ws.__sttStream = createStreamingTranscriber({
  languageCode: tenantLangCode,
  ...(boundedVoice ? { boundedWrites: true } : {}),

  onInterim: (text) => {
    if (!streamActive || !routingReady || guard.closed) return;
    console.log("[stt][interim]", { received: true });
 if (isPlaybackLocked(ws)) {
  console.log("[voice][dispatch_blocked_playback_lock]", {
    callSid: activeCallSid,
  });
  return;
}

    const cleaned = normalizeIncomingVoiceText(text);
    if (!cleaned) return;
    // Some transcribers deliver interim text without a voice-activity begin.
    if (getSession(activeCallSid)?.__speechOwner) {
      inputVersion += 1;
      abandonVoiceWork();
      cancelSpeech(activeCallSid);
    }

    if (!ws.__callbackSegmentOpen) {
      ws.__callbackSpeechSegment = (ws.__callbackSpeechSegment || 0) + 1;
      ws.__callbackSegmentOpen = true;
      ws.__streamingFinal = "";
    }
    ws.__speechActive = true;
    ws.__lastSpeechStartAt = ws.__lastSpeechStartAt || Date.now();
    ws.__streamingInterim = cleaned;

    handleTranscriptPartial(activeCallSid, cleaned);
    noteTranscriptStability(ws, cleaned);
  },

  onFinal: (text) => {
    if (!streamActive || !routingReady || guard.closed) return;
  console.log("[stt][final]", { received: true });

  if (isPlaybackLocked(ws)) return;

  const cleaned = normalizeIncomingVoiceText(text);
  if (!cleaned) return;

  inputVersion += 1;
  pendingVersion += 1;
  abandonVoiceWork();
  cancelSpeech(activeCallSid);
  const existingPending = normalizeIncomingVoiceText(ws.__pendingVoiceTranscript);
  const expectedSlot = getOpenExpectedSlot();
  const expectedSlotName = String(expectedSlot || "").toLowerCase();

  const isOpenTextSlot =
    expectedSlotName.includes("appointment_type") ||
    expectedSlotName.includes("consultation_type") ||
    expectedSlotName.includes("request_type") ||
    expectedSlotName.includes("service") ||
    expectedSlotName.includes("address") ||
    expectedSlotName.includes("vehicle_make") ||
    expectedSlotName.includes("vehicle_model") ||
    expectedSlotName.includes("subject_or_course") ||
    expectedSlotName.includes("pet_name");

  let mergedFinal = cleaned;

  if (
    isOpenTextSlot &&
    existingPending &&
    existingPending !== cleaned &&
    !cleaned.startsWith(existingPending)
  ) {
    mergedFinal = `${existingPending} ${cleaned}`.replace(/\s+/g, " ").trim();
  }

  ws.__streamingFinal = mergedFinal;
  if (!ws.__callbackSegmentOpen) ws.__callbackSpeechSegment = (ws.__callbackSpeechSegment || 0) + 1;
  ws.__callbackPendingSource = "final";
  ws.__callbackPendingSegment = ws.__callbackSpeechSegment;
  ws.__callbackSegmentOpen = false;
  ws.__streamingInterim = "";
  ws.__pendingVoiceTranscript = mergedFinal;
  ws.__pendingVoiceTranscriptStartedAt =
    ws.__pendingVoiceTranscriptStartedAt || Date.now();
  ws.__lastVoiceInputAt = Date.now();

  clearPendingVoiceTurn(ws);

  const scheduledInputVersion = inputVersion;
  ws.__voiceTurnTimer = setTimeout(async () => {
    if (guard.closed || !streamActive || !routingReady || scheduledInputVersion !== inputVersion) return;
    try {
      await dispatchPendingVoiceTurn();
    } catch (err) {
      console.error(`${VOICE_LOG_PREFIX} streaming_final_dispatch_error`, {
        callSid: activeCallSid,
        error: "dispatch_failed",
      });
    }
  }, isOpenTextSlot ? 220 : 90);
},

  onSpeechStart: () => {
    if (!streamActive || !routingReady || guard.closed) return;
    ws.__callbackSpeechSegment = (ws.__callbackSpeechSegment || 0) + 1;
    ws.__callbackSegmentOpen = true;
    ws.__streamingFinal = "";
    ws.__streamingInterim = "";
    clearPendingVoiceTurn(ws);
    inputVersion += 1;
    abandonVoiceWork();
    handleSpeechInterrupted(activeCallSid);
    console.log("[stt][speech_start]", {
  callSid: activeCallSid,
});
    ws.__speechActive = true;
    ws.__lastSpeechStartAt = Date.now();

    if (isPlaybackLocked(ws)) {
      const liveSession = getSession(activeCallSid);
      const livePlayback = ensurePlaybackState(ws);

      endPlaybackLock(ws, activeCallSid, activeStreamSid, "barge_in");
      abandonVoiceWork();
      handleSpeechInterrupted(activeCallSid);

      ws.__isSpeaking = false;
      ws.__speakUntil = 0;

      if (liveSession && liveSession.voiceGate) {
        liveSession.voiceGate.assistantSpeaking = false;
        liveSession.voiceGate.pendingMarks.clear();
      }

      livePlayback.currentMark = null;
    }
  },

  onSpeechEnd: () => {
    if (!streamActive || !routingReady || guard.closed) return;
    console.log("[stt][speech_end]", { received: true });
    ws.__speechActive = false;
    ws.__lastSpeechEndAt = Date.now();

    if (ws.__streamingInterim && !ws.__streamingFinal) {
      inputVersion += 1;
      pendingVersion += 1;
      abandonVoiceWork();
      cancelSpeech(activeCallSid);
      ws.__callbackPendingSource = "interim";
      ws.__callbackPendingSegment = ws.__callbackSpeechSegment ?? 0;
      ws.__pendingVoiceTranscript = ws.__streamingInterim;
      ws.__pendingVoiceTranscriptStartedAt =
        ws.__pendingVoiceTranscriptStartedAt || Date.now();

      clearPendingVoiceTurn(ws);

      const scheduledInputVersion = inputVersion;
      ws.__voiceTurnTimer = setTimeout(async () => {
        if (guard.closed || !streamActive || !routingReady || scheduledInputVersion !== inputVersion) return;
        try {
          await dispatchPendingVoiceTurn();
        } catch (err) {
          console.error(`${VOICE_LOG_PREFIX} speech_end_dispatch_error`, {
            callSid: activeCallSid,
            error: "dispatch_failed",
          });
        }
      }, 160);
    }
  },

  onError: (err) => {
    console.error("❌ [stt-stream] failed");
    guard.fail(1011, "Transcription failed");
  },
});
        if (!guard.admit()) {
          try { ws.__sttStream?.destroy(); } catch {}
          ws.__sttStream = null;
          cleanup();
          return;
        }
        routingReady = true;
        for (const buffered of pendingMedia.splice(0)) await onMessage(buffered);
        pendingMediaBytes = 0;
        if (guard.closed || !streamActive) return;
        const greetingResult = handleGreeting(activeCallSid);
        if (greetingResult && greetingResult.shouldSpeak && streamActive) {
          await synthesizeAndSendReply(
            ws,
            activeCallSid,
            activeStreamSid,
            tenantId,
            tenantLangCode,
            greetingResult.replyText,
            "greeting", guard.fail
          );
        }
      } else if (data.event === "media" && data.media && data.media.payload) {
        mediaPacketCount += 1;

        const payloadBuffer = Buffer.from(data.media.payload, "base64");
        if (routingReady) meteredMediaBytes += payloadBuffer.length;

        // 🔥 HARD BARGE-IN DETECTION (NEW)
const session = getSession(activeCallSid);
const playback = ensurePlaybackState(ws);

// detect ANY speech while assistant is speaking
const userTalkingWhileAssistant =
  ws.__isSpeaking ||
  playback.active ||
  (session && session.voiceGate && session.voiceGate.assistantSpeaking);

// lightweight energy check (reuse your analyzer)
const audioCheckFast = userTalkingWhileAssistant ? analyzeMulawAudio(payloadBuffer) : null;

// if real speech detected → INTERRUPT immediately
if (
  audioCheckFast &&
  (audioCheckFast.rms > Math.max(VOICE_MIN_AUDIO_RMS, 260) ||
   audioCheckFast.peak > Math.max(VOICE_MIN_AUDIO_PEAK, 1400))
) {
  console.log("🛑 [BARGE-IN] User started speaking — interrupting TTS", {
    callSid: activeCallSid,
    rms: audioCheckFast.rms,
    peak: audioCheckFast.peak,
  });

  pushTwilioDebug("barge_in_detected", {
    callSid: activeCallSid,
    rms: audioCheckFast.rms,
    peak: audioCheckFast.peak,
  });

  // 🔴 HARD STOP playback immediately
  endPlaybackLock(ws, activeCallSid, activeStreamSid, "barge_in");
      handleSpeechInterrupted(activeCallSid);

  // 🔴 reset speaking flags
  ws.__isSpeaking = false;
  ws.__speakUntil = 0;

  if (session && session.voiceGate) {
    session.voiceGate.assistantSpeaking = false;
    session.voiceGate.pendingMarks.clear();
  }

  // 🔴 clear any pending assistant audio
  
  // IMPORTANT: do NOT return — continue processing user speech
}

        if (mediaPacketCount <= 5 || mediaPacketCount % 50 === 0) {
          pushTwilioDebug("media", {
            callSid: activeCallSid,
            streamSid: activeStreamSid,
            mediaPacketCount,
            payloadBytes: payloadBuffer.length,
          });
        }

        if (mediaPacketCount <= 5 || mediaPacketCount % 25 === 0) {
          console.log("🎧 [twilio] Media packet received:", {
            callSid: activeCallSid,
            streamSid: activeStreamSid,
            mediaPacketCount,
            payloadBytes: payloadBuffer.length,
          });
        }

        if (!payloadBuffer.length) {
          return;
        }

        if (isPlaybackLocked(ws)) {
          if (mediaPacketCount <= 5 || mediaPacketCount % 50 === 0) {
            pushTwilioDebug("media_ignored_playback_lock", {
              callSid: activeCallSid,
              streamSid: activeStreamSid,
              mediaPacketCount,
            });
          }
          return;
        }
if (ws.__sttStream) {
  ws.__sttStream.writeAudio(payloadBuffer);
}
return;
      } else if (data.event === "mark") {
        if (typeof data.mark?.name !== "string") { guard.fail(); return; }
        const playback = ensurePlaybackState(ws);
        const markName = data.mark && data.mark.name;

        console.log("🔖 [twilio] mark received", {
          callSid: activeCallSid,
          streamSid: activeStreamSid,
          markName,
          expectedMark: playback.currentMark,
        });

        pushTwilioDebug("mark_received", {
          callSid: activeCallSid,
          streamSid: activeStreamSid,
          markName,
          expectedMark: playback.currentMark,
        });

        if (markName && playback.currentMark && markName === playback.currentMark) {
          if (ws.__unplayedConfirmation?.mark === markName) ws.__unplayedConfirmation = null;
          endPlaybackLock(ws, activeCallSid, activeStreamSid, "mark_received");
          handleSpeechComplete(activeCallSid);
        }
      } else if (data.event === "stop") {
        cleanup();
        guard.fail(1000, "Stream stopped");
      }
    } catch (err) {
      console.error("❌ Stream event rejected");
      guard.fail(1008, "Invalid stream event");
      pushTwilioDebug("stream_error", {
        error: "INVALID_STREAM_EVENT",
      });
    }
    if (guard.closed) cleanup();
  }
  function cleanup() {
    if (cleaned) return;
    cleaned = true;
    if (process.env.ACA_USAGE_METERING_ENABLED === "true" && routingReady && /^CA[0-9a-f]{32}$/i.test(activeCallSid || "") && Number.isSafeInteger(tenantId) && mediaPacketCount > 0) {
      const quantity = Math.ceil(meteredMediaBytes / 8000);
      if (quantity > 0) {
        Promise.resolve().then(() => require("../analytics/billableUsage").recordUsage(require("../db/pool"), {tenantId,eventId:activeCallSid,kind:"voice_seconds",quantity})).catch(() => console.error("Verified usage persistence failed"));
      }
    }
    inputVersion += 1;
    abandonVoiceWork();
    cancelSpeech(activeCallSid);
    routingReady = false;
    streamActive = false;
    pendingMedia.length = 0;
    pendingMediaBytes = 0;
    if (ws.__sttStream) {
      try { ws.__sttStream.destroy(); } catch {}
      ws.__sttStream = null;
    }
    clearPendingVoiceTurn(ws);
    ws.__sttBufferBytes = 0;
    endPlaybackLock(ws, activeCallSid, activeStreamSid, "stream_closed");
    resetPhoneCapture(ws);
    handleCallEnded(activeCallSid);
  }
  ws.on("message", onMessage);
  ws.on("error", cleanup);
  ws.on("close", cleanup);
}

module.exports = {
  router,
  handleTwilioStream,
  getTwilioDebugState,
};