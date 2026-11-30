"use strict";

const jwt = require("jsonwebtoken");
const pool = require("../db/pool");

async function partnerAuth(req, res, next) {
  res.set("Cache-Control", "no-store");
  try {
    const authorization = req.headers.authorization;
    if (!authorization?.startsWith("Bearer ")) throw new Error("invalid authorization");
    const token = authorization.slice(7).trim();
    // Use the unverified ID exclusively to select the verification key.
    const partnerId = jwt.decode(token)?.partner_id;
    if (!Number.isSafeInteger(partnerId) || partnerId < 1) throw new Error("invalid partner ID");
    const { rows } = await pool.query("SELECT jwt_secret FROM partners WHERE id=$1 AND status='active'", [partnerId]);
    if (rows.length !== 1) throw new Error("inactive partner");
    const claims = jwt.verify(token, rows[0].jwt_secret, { algorithms: ["HS256"] });
    if (claims.role !== "partner" || claims.purpose !== "partner_access" ||
        claims.partner_id !== partnerId || !Number.isSafeInteger(claims.exp) || claims.tenant_id !== undefined) throw new Error("invalid partner claims");
    req.partner_id = partnerId;
  } catch {
    return res.status(401).json({ ok: false, error: "Unauthorized" });
  }
  return next();
}

module.exports = { partnerAuth };
