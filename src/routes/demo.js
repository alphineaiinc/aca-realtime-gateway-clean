// src/routes/demo.js
// Story 12.8 — Public demo token mint endpoint (short-lived JWT)
// Secure defaults:
// - refuses if DEMO_JWT_SECRET missing
// - strict Origin allowlist in production (fail closed)
// - rate limited per IP

const express = require("express");
const jwt = require("jsonwebtoken");

const { rateLimitIP } = require("../brain/utils/rateLimiters");

const router = express.Router();
router.use(express.json({ limit: "16kb" }));

// -------------------------
// Helpers
// -------------------------
function isProd() {
  return String(process.env.NODE_ENV || "").toLowerCase() === "production";
}

function parseAllowedOrigins() {
  // Comma-separated list. Example:
  // ALLOWED_ORIGINS=https://aca-realtime-gateway-clean.onrender.com,https://alphineai.com,https://www.alphineai.com
  const raw = String(process.env.ALLOWED_ORIGINS || "").trim();
  const list = raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

  // Safe default: include Render base if provided
  const renderBase = String(process.env.RENDER_BASE_URL || "").trim();
  if (renderBase && !list.includes(renderBase)) list.push(renderBase);

  return list;
}

function originAllowed(req) {
  const origin = String(req.headers.origin || "").trim();
  if (!origin) return false;

  const allowed = parseAllowedOrigins();
  if (!allowed.length) return false;

  return allowed.includes(origin);
}

// -------------------------
// Rate limit: demo token mint
// -------------------------
// default: 10 per hour, but allow a small burst (2/min) by stacking another limiter
router.use(
  rateLimitIP({
    windowMs: 60 * 60 * 1000,
    max: parseInt(process.env.DEMO_TOKEN_MAX_PER_HOUR || "10", 10),
    keyPrefix: "demo_token_h",
  })
);

router.use(
  rateLimitIP({
    windowMs: 60 * 1000,
    max: parseInt(process.env.DEMO_TOKEN_MAX_PER_MIN || "2", 10),
    keyPrefix: "demo_token_m",
  })
);

// -------------------------
// POST /api/demo/token
// -------------------------
router.post("/token", async (req, res) => {
  try {
    // Fail closed on origin in production
    if (isProd()) {
      if (!originAllowed(req)) {
        return res.status(403).json({ ok: false, error: "origin_not_allowed" });
      }
    }

    const secret = String(process.env.DEMO_JWT_SECRET || "").trim();
    if (!secret) {
      // Secure default: no demo tokens without explicit secret
      return res.status(503).json({ ok: false, error: "demo_disabled" });
    }

    const tenantId = parseInt(process.env.DEMO_TENANT_ID || "1", 10) || 1;
    const ttlSec = parseInt(process.env.DEMO_TOKEN_TTL_SEC || "900", 10); // default 15 min

    const issuer = String(process.env.JWT_ISSUER || "alphine-ai").trim();
    const audience = String(process.env.JWT_AUDIENCE || "aca-demo").trim();

    const payload = {
      role: "demo",
      tenant_id: tenantId,
      // keep it minimal; no PII
    };

    const token = jwt.sign(payload, secret, {
      expiresIn: ttlSec,
      issuer,
      audience,
    });

    res.set("Cache-Control", "no-store");
    return res.json({
      ok: true,
      token,
      expires_in: ttlSec,
      tenant_id: tenantId,
      locale_default: String(process.env.DEMO_LOCALE_DEFAULT || "en-US"),
    });
  } catch (err) {
    return res.status(500).json({ ok: false, error: "demo_token_error" });
  }
});

// Separate audience and derived key keep synthetic tokens outside all live demo consumers.
const syntheticAudience = "aca-synthetic-demo";
function syntheticAccess(req, res, next) {
  res.set("Cache-Control", "no-store");
  if (process.env.ACA_SYNTHETIC_DEMO_ENABLED !== "true") return res.status(404).json({ ok: false });
  if (!originAllowed(req)) return res.status(403).json({ ok: false });
  if (Object.keys(req.body || {}).length || Object.keys(req.query || {}).length) {
    return res.status(400).json({ ok: false, error: "fixture_only" });
  }
  const secret = String(process.env.DEMO_JWT_SECRET || "").trim();
  if (!secret) return res.status(503).json({ ok: false });
  req.syntheticDemoKey = require("node:crypto").createHmac("sha256", secret).update(syntheticAudience).digest();
  next();
}

router.post("/synthetic/token", syntheticAccess, (req, res) => {
  const token = jwt.sign({ purpose: "synthetic_demo" }, req.syntheticDemoKey, {
    algorithm: "HS256", issuer: "alphine-ai", audience: syntheticAudience, expiresIn: 300,
  });
  return res.json({ ok: true, token, expires_in: 300 });
});

router.post("/synthetic/scenario", syntheticAccess, (req, res) => {
  try {
    const auth = /^Bearer ([A-Za-z0-9._-]{1,4096})$/.exec(req.headers.authorization || "");
    if (!auth) throw Error("MISSING_TOKEN");
    const claims = jwt.verify(auth[1], req.syntheticDemoKey, {
      algorithms: ["HS256"], issuer: "alphine-ai", audience: syntheticAudience,
    });
    if (claims.purpose !== "synthetic_demo" || Object.hasOwn(claims, "tenant_id")) throw Error("INVALID_TOKEN");
  } catch {
    return res.status(401).json({ ok: false });
  }

  const { buildWorkflowDefinition } = require("../voice/workflowDefinitionCatalog");
  const { computeWorkflowState } = require("../voice/workflowStateEngine");
  const { callTool } = require("../marketplace/publicTools");
  const clusterSchema = buildWorkflowDefinition("generic");
  const slots = { name: "Sample Caller", phone: "+14165550100", date: "2030-06-15", time: "2 pm" };
  const state = computeWorkflowState({ clusterSchema, session: {}, extraction: {
    intent: "capture_request", slot_updates: slots,
  } });
  return res.json({
    ok: true, synthetic: true,
    capabilities: callTool("aca_get_capabilities").content,
    steps: [
      { stage: "onboarding_preview", workflow: clusterSchema.cluster_id },
      { stage: state.workflowStatus, details: state.confirmationSlots },
      { stage: "request_preview", persisted: false, notificationSent: false, bookingConfirmed: false },
    ],
  });
});

module.exports = router;