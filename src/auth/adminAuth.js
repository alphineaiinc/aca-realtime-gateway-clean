"use strict";

const jwt = require("jsonwebtoken");

function adminAuth(req, res, next) {
  res.set("Cache-Control", "no-store");
  try {
    const header = req.headers.authorization;
    if (!header?.startsWith("Bearer ")) throw new Error("invalid authorization");
    const claims = jwt.verify(header.slice(7).trim(), process.env.JWT_SECRET, {
      algorithms: ["HS256"], issuer: "alphine-ai", audience: "aca-admin",
    });
    if (claims.role !== "admin" || claims.purpose !== "platform_admin" ||
        !Number.isSafeInteger(claims.exp) || typeof claims.sub !== "string" || !claims.sub.trim() ||
        claims.tenant_id !== undefined || claims.partner_id !== undefined) {
      return res.status(403).json({ ok: false, error: "forbidden" });
    }
    req.user = claims;
  } catch {
    return res.status(401).json({ ok: false, error: "unauthorized" });
  }
  return next();
}

module.exports = { adminAuth };
