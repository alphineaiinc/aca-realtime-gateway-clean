"use strict";

const express = require("express");
const jwt = require("jsonwebtoken");
const { partnerAuth } = require("../auth/partnerAuth");
const { adminAuth } = require("../auth/adminAuth");
const pool = require("../db/pool");

const router = express.Router();
const ingressRateLimit = require("../security/ingressLimit").ingressLimit({ max: 30 });
const sharedLimit = require("../middleware/postgresRateLimit").createPostgresRateLimiter({
  pool, scope: "partner-payout", max: 30,
});

function noStore(_req, res, next) {
  res.set("Cache-Control", "no-store");
  return next();
}

router.post("/partner/payout", noStore, ingressRateLimit, adminAuth, sharedLimit, (_req, res) =>
  res.status(503).json({ ok: false, error: "Verified payout settlement unavailable" }));

function historyAuth(req, res, next) {
  const authorization = req.headers.authorization || "";
  // Unverified claims only select a verifier. Both paths must authenticate.
  const purpose = authorization.startsWith("Bearer ") &&
    jwt.decode(authorization.slice(7).trim())?.purpose;
  const authenticate = purpose === "platform_admin" ? adminAuth : partnerAuth;
  return authenticate(req, res, next);
}

router.get("/partner/payouts", noStore, ingressRateLimit, historyAuth, sharedLimit, async (req, res) => {
  try {
    const fields = "SELECT id, partner_id, amount, status, requested_at FROM partner_payouts";
    const order = " ORDER BY requested_at DESC LIMIT 50";
    const result = req.user?.role === "admin"
      ? await pool.query(fields + order)
      : await pool.query(fields + " WHERE partner_id=$1" + order, [req.partner_id]);
    return res.json({ ok: true, payouts: result.rows });
  } catch {
    return res.status(500).json({ ok: false, error: "internal_error" });
  }
});

module.exports = router;
