"use strict";
const express = require("express");
const router = express.Router();

// Keep unverified account creation and email-only login closed even when
// this optional router is mounted separately from the main application.
router.post(["/public/signup", "/public/login"], (req, res) => {
  res.set("Cache-Control", "no-store");
  return res.status(403).json({ok:false, error:"verified_onboarding_required"});
});

router.get("/public/test", (req, res) => {
  res.json({
    ok: true,
    message: "Public routes are active",
    timestamp: new Date().toISOString(),
  });
});

module.exports = router;
