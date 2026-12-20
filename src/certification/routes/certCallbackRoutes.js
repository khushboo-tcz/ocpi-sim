const express = require("express");
const router = express.Router();
const { recordCallbackEvent, getCallbackEvents } = require("../engine/callbackRegistry");
const { maskHeaders, maskObject } = require("../utils/maskingUtil");

function ocpiOk(data = null, msg = "Success") {
  return {
    data,
    status_code: 1000,
    status_message: msg,
    timestamp: new Date().toISOString(),
  };
}

function getBaseUrl(req, projectId, runToken) {
  const configured = (process.env.CERT_PUBLIC_BASE_URL || "").replace(/\/+$/, "");
  if (configured) return `${configured}/ocpi-cert/${projectId}/${runToken}`;
  const proto = req.get("x-forwarded-proto") || req.protocol || "http";
  return `${proto}://${req.get("host")}/ocpi-cert/${projectId}/${runToken}`;
}

/**
 * Run-scoped mock OCPI 2.2.1 counterparty endpoints for Credentials handshake & async callbacks.
 * Mounted at /ocpi-cert/:projectId/:runToken/*
 */
router.get("/:projectId/:runToken/versions", (req, res) => {
  const { projectId, runToken } = req.params;
  const base = getBaseUrl(req, projectId, runToken);
  recordCallbackEvent(projectId, runToken, {
    tag: "versions",
    method: "GET",
    path: req.originalUrl,
    headers: maskHeaders(req.headers),
  });
  return res.json(ocpiOk([{ version: "2.2.1", url: `${base}/2.2.1/` }]));
});

router.get("/:projectId/:runToken/2.2.1", (req, res) => {
  const { projectId, runToken } = req.params;
  const base = getBaseUrl(req, projectId, runToken);
  recordCallbackEvent(projectId, runToken, {
    tag: "version_details",
    method: "GET",
    path: req.originalUrl,
    headers: maskHeaders(req.headers),
  });
  return res.json(
    ocpiOk({
      version: "2.2.1",
      endpoints: [
        { identifier: "credentials", role: "SENDER", url: `${base}/credentials` },
        { identifier: "locations", role: "RECEIVER", url: `${base}/locations` },
        { identifier: "tariffs", role: "RECEIVER", url: `${base}/tariffs` },
        { identifier: "sessions", role: "RECEIVER", url: `${base}/sessions` },
        { identifier: "cdrs", role: "RECEIVER", url: `${base}/cdrs` },
        { identifier: "tokens", role: "SENDER", url: `${base}/tokens` },
        { identifier: "commands", role: "SENDER", url: `${base}/commands` },
        { identifier: "chargingprofiles", role: "SENDER", url: `${base}/chargingprofiles` },
      ],
    })
  );
});

// Deliberate 2.1.1-only versions mock for CRD-ALL-011 negative version negotiation test
router.get("/:projectId/:runToken/only-211/versions", (req, res) => {
  const { projectId, runToken } = req.params;
  const base = getBaseUrl(req, projectId, runToken);
  recordCallbackEvent(projectId, runToken, {
    tag: "only_211_versions",
    method: "GET",
    path: req.originalUrl,
    headers: maskHeaders(req.headers),
  });
  return res.json(ocpiOk([{ version: "2.1.1", url: `${base}/only-211/2.1.1/` }]));
});

// Capture async CommandResult, ChargingProfileResult, and interactive client callbacks
router.all("/:projectId/:runToken/commands/callback/:corrId", (req, res) => {
  const { projectId, runToken, corrId } = req.params;
  recordCallbackEvent(projectId, runToken, {
    tag: `command:${corrId}`,
    method: req.method,
    path: req.originalUrl,
    headers: maskHeaders(req.headers),
    body: maskObject(req.body || null),
  });
  return res.json(ocpiOk(null, "CommandResult captured by ChargeRoam CertLab"));
});

router.all("/:projectId/:runToken/chargingprofiles/callback/:corrId", (req, res) => {
  const { projectId, runToken, corrId } = req.params;
  recordCallbackEvent(projectId, runToken, {
    tag: `chargingprofile:${corrId}`,
    method: req.method,
    path: req.originalUrl,
    headers: maskHeaders(req.headers),
    body: maskObject(req.body || null),
  });
  return res.json(ocpiOk(null, "ChargingProfile callback captured by ChargeRoam CertLab"));
});

// Generic listener endpoint for client-initiated pushes (Locations/Sessions/CDRs/etc.)
router.all("/:projectId/:runToken/{*splat}", (req, res) => {
  const { projectId, runToken } = req.params;
  recordCallbackEvent(projectId, runToken, {
    tag: "generic",
    method: req.method,
    path: req.originalUrl,
    headers: maskHeaders(req.headers),
    body: maskObject(req.body || null),
  });
  return res.json(ocpiOk(null, "Received by OCPI Certification Listener"));
});

// Internal helper export
module.exports = router;
module.exports.getCallbackEvents = getCallbackEvents;
