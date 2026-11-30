"use strict";

const express = require("express");
const path = require("node:path");
const { adminAuth } = require("../auth/adminAuth");
const { ingressLimit } = require("../security/ingressLimit");
const { rateLimit } = require("express-rate-limit");

const router = express.Router();
const protectedRoute = [
  (_req, res, next) => { res.set("Cache-Control", "no-store"); next(); },
  ingressLimit({ max: 30 }),
  rateLimit({ windowMs: 60000, limit: 30, passOnStoreError: false }),
  adminAuth,
];

router.get(["/", "/index.html"], protectedRoute, (_req, res) =>
  res.sendFile(path.join(__dirname, "../../public/dashboard/index.html"), { cacheControl: false }));
router.get("/data", protectedRoute, (_req, res) => res.json({ entries: [], rawLogsAvailable: false }));
router.get("/brain-status", protectedRoute, (_req, res) =>
  res.status(503).json({ ok: false, error: "diagnostics_unavailable" }));

module.exports = router;
