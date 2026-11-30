// src/routes/partnerLegal.js
const express = require("express");
const { partnerAuth } = require("../auth/partnerAuth");
const { generatePartnerTermsPDF, recordAcceptance } = require("../brain/utils/legalManager");
const crypto = require("crypto");
const fs = require("fs");

const router = express.Router();
const ingressRateLimit = require('../security/ingressLimit').ingressLimit({ max: 30 });
const sharedIpLimit = require('../middleware/postgresRateLimit').createPostgresRateLimiter({ pool: require('../db/pool'), scope: 'partner-legal-ip', max: 30, ipBased: true });

function legalVersion() {
  const version = process.env.LEGAL_CURRENT_VERSION;
  return typeof version === "string" && /^\d+(?:\.\d+){0,3}$/.test(version) ? version : null;
}

router.use("/partner/legal", (_req, res, next) => {
  res.set("Cache-Control", "no-store");
  next();
});

// Download current Partner Terms
router.get("/partner/legal/download", ingressRateLimit, sharedIpLimit, async (req, res) => {
  try {
    const version = legalVersion();
    if (!version) return res.status(503).json({ ok: false, error: "agreement_version_unavailable" });
    const pdfPath = await generatePartnerTermsPDF(version);

    if (!fs.existsSync(pdfPath)) {
      throw new Error("PDF file not found after generation");
    }

    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `attachment; filename="PartnerTerms_v${version}.pdf"`);

    const stream = fs.createReadStream(pdfPath);
    stream.pipe(res);

    stream.on("error", (err) => {
      console.error("Stream error:", err);
      if (!res.headersSent) {
        return res.status(500).json({ ok: false, error: "internal_error" });
      }
    });
  } catch (err) {
    console.error("❌ Error generating partner terms PDF:", err);
    res.status(500).json({ ok: false, error: "internal_error" });
  }
});

// Record acceptance
router.post("/partner/legal/accept", ingressRateLimit, sharedIpLimit, partnerAuth, async (req, res) => {
  try {
    const version = legalVersion();
    if (!version) return res.status(503).json({ ok: false, error: "agreement_version_unavailable" });
    if (req.body?.accepted !== true || req.body.version !== version) {
      return res.status(400).json({ ok: false, error: "explicit_current_version_acceptance_required" });
    }

    const partner_id = req.partner_id;
    const ip = req.ip || req.socket.remoteAddress || "";
    const signature = crypto.randomBytes(16).toString("hex");

    await recordAcceptance(partner_id, version, ip, signature);
    res.json({ ok: true, version, signature });
  } catch (err) {
    console.error("❌ Error in /partner/legal/accept:", err);
    res.status(500).json({ ok: false, error: "internal_error" });
  }
});

module.exports = router;
