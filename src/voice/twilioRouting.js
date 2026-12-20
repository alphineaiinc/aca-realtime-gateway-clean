"use strict";
const crypto = require("node:crypto");
const { pilotEnabled, NOTICE } = require("./realtimePilot");
const { informationLine, INFO_NOTICE, reserveSQL, additionalReserveSQL, confirmLease, releaseLine } = require("./realtimeLine");
const {offerPreview,MENU_NOTICE}=require("./demoPreview");
const { logEvent } = require("./voiceLogger");
const twilio = require("twilio");
const { isValidatedRoutingContext } = require("./tenantResolver");
const hash = (token) => crypto.createHash("sha256").update(token).digest("hex");
const sid = (value, prefix) => typeof value === "string" && new RegExp(`^${prefix}[a-fA-F0-9]{32}$`).test(value);
function createTwilioRouting({ query, resolve, env = process.env }) {
  // Separate encryption key/domain from Twilio's request-signature computation.
  function tokenKey() {
    return crypto.hkdfSync("sha256", env.TWILIO_AUTH_TOKEN, "aca-029", "stream-token-retry-v1", 32);
  }
  function seal(token) {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv("aes-256-gcm", tokenKey(), iv);
    const ciphertext = Buffer.concat([cipher.update(token, "utf8"), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString("base64url");
  }
  function open(envelope) {
    const bytes = Buffer.from(envelope, "base64url");
    if (bytes.length !== 71) throw new Error("INVALID_GRANT");
    const decipher = crypto.createDecipheriv("aes-256-gcm", tokenKey(), bytes.subarray(0, 12));
    decipher.setAuthTag(bytes.subarray(12, 28));
    return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString("utf8");
  }
  function callbackUrl(kind) {
    const suffix = kind === "status" ? "/twilio/status" : "/twilio/stream-status";
    const configured = kind === "status" ? env.TWILIO_STATUS_WEBHOOK_URL : env.TWILIO_STREAM_STATUS_WEBHOOK_URL;
    const url = new URL(configured || new URL(suffix, env.TWILIO_VOICE_WEBHOOK_URL).href);
    if (url.protocol !== "https:" || url.pathname !== suffix || url.search || url.hash || url.username || url.password) throw new Error("INVALID_CALLBACK_URL");
    return url.href;
  }
  function unavailable(res) {
    res.set?.("Retry-After", "5");
    return res.status(503).send("Call routing unavailable");
  }
  function statusCallback(kind, req, res) {
    // Only POST form callbacks have an established contract in this deployment.
    if (req.method !== "POST") { res.set?.("Allow", "POST"); return res.status(405).send("Method not allowed"); }
    if (String(req.headers["content-type"] || "").split(";")[0].trim().toLowerCase() !== "application/x-www-form-urlencoded") return res.status(415).send("Unsupported media type");
    let url;
    try {
      url = callbackUrl(kind);
      if (!env.TWILIO_AUTH_TOKEN || !sid(env.TWILIO_ACCOUNT_SID, "AC")) return unavailable(res);
    } catch { return unavailable(res); }
    const body = req.body;
    const signature = req.headers["x-twilio-signature"];
    let verified = false;
    try {
      verified = !!body && !Array.isArray(body) && typeof signature === "string" &&
        body.AccountSid === env.TWILIO_ACCOUNT_SID && sid(body.CallSid, "CA") &&
        twilio.validateRequest(env.TWILIO_AUTH_TOKEN, signature, url, body);
    } catch {}
    if (!verified) return res.status(403).send("Forbidden");
    logEvent(null, kind === "status" ? "STATUS_CALLBACK" : "STREAM_STATUS_CALLBACK", {
      status: body.CallStatus, streamEvent: body.StreamEvent,
    });
    return res.sendStatus(200);
  }
  function configuration() {
    try {
      const webhook = new URL(env.TWILIO_VOICE_WEBHOOK_URL);
      const stream = new URL(env.TWILIO_STREAM_URL);
      if (!env.TWILIO_AUTH_TOKEN || !sid(env.TWILIO_ACCOUNT_SID, "AC") ||
          webhook.protocol !== "https:" || webhook.pathname !== "/twilio/voice" || webhook.search || webhook.hash || webhook.username || webhook.password ||
          stream.protocol !== "wss:" || stream.pathname !== "/ws/twilio-stream" || stream.search || stream.hash || stream.username || stream.password) return null;
      return { webhook: webhook.href, stream: stream.href, streamStatus: callbackUrl("stream-status") };
    } catch { return null; }
  }
  async function voiceWebhook(req, res) {
    const config = configuration();
    if (!config) return res.status(503).send("Voice routing unavailable");
    const body = req.body;
    const signature = req.headers["x-twilio-signature"];
    let verified = false;
    try {
      verified = !!body && typeof body === "object" && !Array.isArray(body) &&
        typeof signature === "string" && body.AccountSid === env.TWILIO_ACCOUNT_SID &&
        sid(body.CallSid, "CA") && twilio.validateRequest(env.TWILIO_AUTH_TOKEN, signature, config.webhook, body);
    } catch {}
    if (!verified) return res.status(403).send("Forbidden");
    let context;
    try { context = await resolve({ calledNumber: body.To, callSid: body.CallSid, accountSid: body.AccountSid }); }
    catch { return unavailable(res); }
    if (!context || context.reason === "ROUTING_UNAVAILABLE") return unavailable(res);
    if (!context.ok) return res.status(403).send("Call routing unavailable");
    let realtime, permanent;
    try { permanent=informationLine(context); realtime = permanent || pilotEnabled(context); } catch { return unavailable(res); }
    const candidate = crypto.randomBytes(32).toString("base64url");
    let token;
    try {
      // Concurrent/retried signed requests get the SAME still-pending capability.
      // No rotation, expiry extension or second admission, even across workers.
      const additional = permanent && context.admissionNumber !== context.calledNumber;
      const params = [hash(candidate), context.callSid, context.accountSid, context.tenantId, context.calledNumber, seal(candidate)];
      if (additional) params.push(context.admissionNumber);
      const grants = await query(permanent ? (additional ? additionalReserveSQL : reserveSQL) : `INSERT INTO public.voice_stream_grants AS existing
        (token_hash, call_sid, account_sid, tenant_id, called_number, expires_at, token_ciphertext)
        VALUES ($1, $2, $3, $4, $5, CURRENT_TIMESTAMP + INTERVAL '60 seconds', $6)
        ON CONFLICT (call_sid) DO UPDATE SET call_sid = existing.call_sid
        WHERE existing.account_sid = EXCLUDED.account_sid AND existing.tenant_id = EXCLUDED.tenant_id
          AND existing.called_number = EXCLUDED.called_number AND existing.consumed_at IS NULL
          AND existing.expires_at > CURRENT_TIMESTAMP
        RETURNING token_hash, token_ciphertext`,
      params);
      if (grants.rows.length !== 1) {
        if (permanent) {
          const busy = new twilio.twiml.VoiceResponse();
          busy.reject({reason:"busy"});
          return res.status(200).type("text/xml").send(busy.toString());
        }
        // Acknowledge already-consumed/expired/conflicting replay without a Stream.
        return res.status(200).type("text/xml").send(new twilio.twiml.VoiceResponse().toString());
      }
      token = open(grants.rows[0].token_ciphertext);
      if (hash(token) !== grants.rows[0].token_hash) throw new Error("INVALID_GRANT");
    } catch { return unavailable(res); }
    const response = new twilio.twiml.VoiceResponse();
    if (permanent && context.reception) {
      const {notice,noticeLanguage}=context.reception;
      response.say({language:noticeLanguage},notice);
    } else if (permanent && await offerPreview(query,context)) {
      response.say(MENU_NOTICE);
    } else if (realtime) response.say(permanent ? INFO_NOTICE : NOTICE);
    const stream = response.connect().stream({ url: config.stream, name: "aca-live-stream",
      statusCallback: config.streamStatus,
      statusCallbackMethod: "POST" });
    stream.parameter({ name: "routingToken", value: token });
    // Informational only; the stream consumer never trusts this value.
    stream.parameter({ name: "calledNumber", value: context.calledNumber });
    if (realtime) response.hangup();
    else response.pause({ length: 60 });
    return res.status(200).type("text/xml").send(response.toString());
  }
  async function consumeStart(start) {
    if (!configuration() || !start || !sid(start.callSid, "CA") ||
        start.accountSid !== env.TWILIO_ACCOUNT_SID || !sid(start.streamSid, "MZ")) return null;
    const token = start.customParameters?.routingToken;
    if (typeof token !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
    try {
      // Atomic claim shared by all workers. Keep consumed rows to reject repeated webhooks.
      const result = await query(`UPDATE public.voice_stream_grants SET consumed_at = CURRENT_TIMESTAMP
        WHERE token_hash = $1 AND consumed_at IS NULL AND expires_at > CURRENT_TIMESTAMP
          AND call_sid = $2 AND account_sid = $3 RETURNING tenant_id, called_number`,
      [hash(token), start.callSid, start.accountSid]);
      if (result.rows.length !== 1) return null;
      const grant = result.rows[0];
      const context = await resolve({ calledNumber: grant.called_number, callSid: start.callSid, accountSid: start.accountSid });
      if (!isValidatedRoutingContext(context) || context.tenantId !== grant.tenant_id) return null;
      if (!await confirmLease(query,context)) return null;
      await offerPreview(query,context);
      return context;
    } catch { return null; }
  }
  return { voiceWebhook, consumeStart, statusCallback, release:route=>releaseLine(query,route) };
}
void require("../db/inboundVoice").checkBinding();
let service;
function getRouting() {
  if (!service) {
    const query = (...args) => require("../db/inboundVoice").inboundPool().query(...args);
    const resolve = require("./tenantResolver").createTenantResolver({ query });
    service = createTwilioRouting({ query, resolve });
  }
  return service;
}
module.exports = { createTwilioRouting, getRouting };
