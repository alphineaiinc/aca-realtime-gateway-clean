// src/routes/tenant.js
const express = require("express");
const jwt = require("jsonwebtoken");
const router = express.Router();
const pool = require("../db/pool");

// No tenant IDs, shared provisioning headers or email lookups prove
// membership. Pilot preparation is offline and does not issue logins.
router.post(["/login", "/provision"], (req, res) => {
  res.set("Cache-Control", "no-store");
  return res.status(403).json({ok:false, error:"verified_onboarding_required"});
});

// GET /tenant/profile (JWT required)
// ---------------------------------------------------------------------------
router.get("/profile", async (req, res) => {
  try {
    const auth = req.headers.authorization || "";

    if (!auth.startsWith("Bearer ")) {
      return res.status(401).json({ ok: false, error: "unauthorized" });
    }

    const token = auth.slice(7).trim();
    const decoded = jwt.verify(token, process.env.JWT_SECRET);

    const tenantId = decoded.tenant_id;

    const { rows } = await pool.query(
      `SELECT t.id AS tenant_id,
              t.email,
              t.preferred_lang,
              t.business_type,
              b.id AS business_id
       FROM master_tenants t
       LEFT JOIN businesses b ON t.id=b.id
       WHERE t.id=$1`,
      [tenantId]
    );

    if (rows.length === 0) {
      return res.status(404).json({ ok: false, error: "tenant_not_found" });
    }

    return res.json({ ok: true, profile: rows[0] });
  } catch (err) {
    console.error("Profile error:", err);
    return res.status(401).json({ ok: false, error: "unauthorized" });
  }
});

module.exports = router;