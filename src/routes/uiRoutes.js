const express = require("express");
const router = express.Router();
const crypto = require("node:crypto");
const mongoose = require("mongoose");
const { getConnectionStatus } = require("../db/connection");
const OcpiConnectionProfile = require("../models/OcpiConnectionProfile");
const OcpiEndpoint = require("../models/OcpiEndpoint");
const OcpiVersion = require("../models/OcpiVersion");
const OcpiApiLog = require("../models/OcpiApiLog");
const { OcpiLocation } = require("../models/OcpiLocation");
const OcpiTariff = require("../models/OcpiTariff");
const OcpiSession = require("../models/OcpiSession");
const OcpiCdr = require("../models/OcpiCdr");
const OcpiToken = require("../models/OcpiToken");
const OcpiEmspTariff = require("../models/OcpiEmspTariff");
const OcpiEmspLocation = require("../models/OcpiEmspLocation");
const OcpiEmspSession = require("../models/OcpiEmspSession");
const OcpiEmspCdr = require("../models/OcpiEmspCdr");
const User = require("../models/User");
const {
  performEmspHandshake,
  pullTariffsFromCpo,
  pullLocationsFromCpo,
  sendStartSessionCommand,
  sendStopSessionCommand,
  deleteEmspHandshake,
} = require("../services/emspService");
const { pushLocationsToEmsp } = require("../services/cpoPushService");
const {
  CONFIG,
  simulator,
  state,
  memoryLocations,
  memoryTariffs,
  memorySessions,
  memoryCdrs,
  memoryTokens,
  memoryCommands,
  memoryChargingProfiles,
  toCleanOcpiLocation,
  toCleanOcpiTariff,
  localRoles,
  localCredentials,
  unwrapOcpiResponse,
  requestHeaders,
  encodeTokenForHeader,
  trackedRequest,
  persistHandshakeToDb,
  persistDirectLocationProfile,
  restoreStateFromDb,
  registerPendingHandshakeToken,
  getActiveSimulatorToken,
  log,
} = require("../services/simulatorState");
const {
  isValidIanaTimeZone,
  checkPowerConsistency,
  formatPriceSummary,
  validateLocationPayload,
  ensureDefaultTariff,
} = require("../services/cpoLocationService");
const { verifyPassword } = require("../services/authService");
const {
  getSimulationConfig,
  updateSimulationConfig,
  getActiveSimulationState,
  handleStartSessionCommand,
  handleStopSessionCommand,
  resetSimulation,
  clearSimulationOperations,
  getDiscoveredEmspSessionsUrl,
  getDiscoveredEmspLocationsUrl,
  pushEvseStatusUpdate,
  setEvseStatus,
  getAuthHeaders,
  cleanHeadersForHttp,
} = require("../services/sessionSimulationService");
const { getMemoryLogs, clearMemoryLogs } = require("../services/logger");
const {
  validateTransactionWithJsonSchemas,
  getLoadedSchemaCount,
  getLoadedSchemaNames,
  getRawSchema,
  validateAgainstSchema,
} = require("../services/ocpiJsonSchemaService");
const {
  getRetentionConfig,
  updateRetentionConfig,
  computeNextRunAt,
  runRetentionCleanup,
} = require("../services/retentionScheduler");

/* -------------------------------------------------------------------------- */
/* MULTI-TENANT OWNERSHIP & QUOTA HELPERS                                     */
/* -------------------------------------------------------------------------- */
function getReqUserId(req) {
  return String(req.user?.id || "SUPER_ADMIN");
}

async function assertProfileOwned(req, profileId) {
  if (!profileId || !mongoose.isValidObjectId(profileId)) return null;
  const profile = await OcpiConnectionProfile.findById(profileId);
  if (!profile) return null;
  if (req.user?.isSuperAdmin) return profile;
  const uid = getReqUserId(req);
  const assigned = Array.isArray(profile.assignedUserIds) ? profile.assignedUserIds.map(String) : [];
  if (String(profile.userId || "SUPER_ADMIN") === uid || assigned.includes(uid)) {
    return profile;
  }
  return null;
}

function buildTenantVisibilityFilter(userId) {
  return { $or: [{ userId }, { assignedUserIds: userId }] };
}

/**
 * Link any historical unlinked (profileId: null) handshake logs (GET /versions, GET /details, POST /credentials)
 * back to their OcpiConnectionProfile so assigned users can see everything sent/received in that handshake.
 */
async function backfillUnlinkedHandshakeLogs(profiles = []) {
  if (getConnectionStatus() !== "CONNECTED" || !Array.isArray(profiles) || !profiles.length) return;
  try {
    for (const p of profiles) {
      if (!p?._id) continue;
      const urls = [p.remoteVersionsUrl, p.remoteCredentialsUrl]
        .filter((u) => typeof u === "string" && u.trim())
        .map((u) => u.trim());
      if (!urls.length) continue;

      const urlVariants = [...new Set(urls.flatMap((u) => {
        const stripped = u.replace(/\/+$/, "");
        return [stripped, `${stripped}/`];
      }))];

      const unlinkedFilter = { $or: [{ profileId: null }, { profileId: { $exists: false } }] };
      const matched = await OcpiApiLog.find({
        $and: [
          unlinkedFilter,
          { $or: [{ url: { $in: urlVariants } }, { "request.url": { $in: urlVariants } }] },
        ],
      })
        .select("_id correlationId")
        .lean();

      if (!matched.length) continue;
      const corrIds = [...new Set(matched.map((m) => m.correlationId).filter(Boolean))];
      const ids = matched.map((m) => m._id);

      const updateOr = [{ _id: { $in: ids } }];
      if (corrIds.length) updateOr.push({ correlationId: { $in: corrIds } });

      await OcpiApiLog.updateMany(
        { $and: [unlinkedFilter, { $or: updateOr }] },
        { $set: { profileId: p._id } }
      );
    }
  } catch (err) {
    console.warn("[Logs] Handshake log backfill warning:", err.message);
  }
}

async function consumeUserAction(req, permissionKey, actionLabel) {
  if (!req.user || req.user.isSuperAdmin) return { allowed: true };
  if (permissionKey && req.user.permissions && req.user.permissions[permissionKey] === false) {
    return {
      allowed: false,
      status: 403,
      error: `Permission denied: Your account is not allowed to ${actionLabel}. Contact the Super Admin.`,
    };
  }
  if (getConnectionStatus() !== "CONNECTED" || !mongoose.isValidObjectId(req.user.id)) {
    return { allowed: true };
  }
  const maxPerDay = req.user.limits?.maxActionsPerDay ?? 100;
  const today = new Date().toISOString().slice(0, 10);
  const currentCount = req.user.actionStats?.date === today ? (req.user.actionStats?.count || 0) : 0;
  if (maxPerDay > 0 && currentCount >= maxPerDay) {
    return {
      allowed: false,
      status: 429,
      error: `Daily action limit reached (${currentCount}/${maxPerDay} actions today). Contact the Super Admin to increase your limit.`,
    };
  }
  if (req.user.actionStats?.date === today) {
    await User.updateOne({ _id: req.user.id }, { $inc: { "actionStats.count": 1 } });
  } else {
    await User.updateOne({ _id: req.user.id }, { $set: { actionStats: { date: today, count: 1 } } });
  }
  return { allowed: true };
}

async function buildUserLookupMap() {
  const map = new Map([["SUPER_ADMIN", { username: "Super Admin", displayName: "Super Admin" }]]);
  if (getConnectionStatus() === "CONNECTED") {
    const users = await User.find({}).select("username displayName").lean();
    for (const u of users) {
      map.set(String(u._id), { username: u.username, displayName: u.displayName || u.username });
    }
  }
  return map;
}

async function checkHandshakeQuota(req, additionalCount = 1) {
  if (!req.user || req.user.isSuperAdmin) return { allowed: true };
  if (req.user.permissions?.canCreateHandshake === false) {
    return {
      allowed: false,
      error: "Your account is not permitted to create new handshakes. Ask the Super Admin to assign a handshake to you.",
    };
  }
  if (getConnectionStatus() !== "CONNECTED") return { allowed: true };
  const maxAllowed = req.user.limits?.maxHandshakes ?? 2;
  const currentCount = await OcpiConnectionProfile.countDocuments({ userId: getReqUserId(req) });
  if (currentCount + additionalCount > maxAllowed) {
    return {
      allowed: false,
      error: `Handshake limit reached (${currentCount}/${maxAllowed}). Contact the administrator to increase your quota.`,
    };
  }
  return { allowed: true };
}

async function checkCpoLocationQuota(req) {
  if (!req.user || req.user.isSuperAdmin) return { allowed: true };
  if (req.user.permissions?.canCreateLocation === false) {
    return {
      allowed: false,
      error: "Your account is not permitted to create new CPO locations. Ask the Super Admin to assign locations to you.",
    };
  }
  if (getConnectionStatus() !== "CONNECTED") return { allowed: true };
  const maxAllowed = req.user.limits?.maxCpoLocations ?? 5;
  const currentCount = await OcpiLocation.countDocuments({ userId: getReqUserId(req) });
  if (currentCount >= maxAllowed) {
    return {
      allowed: false,
      error: `CPO Location limit reached (${currentCount}/${maxAllowed}). Contact the administrator to increase your quota.`,
    };
  }
  return { allowed: true };
}

/* -------------------------------------------------------------------------- */
/* HANDSHAKE & CONNECTIONS                                                    */
/* -------------------------------------------------------------------------- */

// Initiate outgoing credentials handshake
router.post("/handshake", async (req, res) => {
  const {
    partnerVersionsUrl,
    bootstrapToken,
    role,
    partyId,
    countryCode,
    businessName,
    supportDualRole,
    tokenHeaderFormat,
  } = req.body || {};

  const allowDualRole = supportDualRole === true || supportDualRole === "true" || supportDualRole === 1 || supportDualRole === "1";
  const cleanToken = String(bootstrapToken || "").trim();
  const cleanVersionsUrl = String(partnerVersionsUrl || "").trim();
  const requestedFormat = String(tokenHeaderFormat || "auto").toLowerCase();

  try {
    if (!cleanVersionsUrl || !cleanToken) {
      return res.status(400).json({ status: "ERROR", error: "Partner Versions URL and bootstrap token are required." });
    }

    const nextRole = String(role || simulator.role || "EMSP").toUpperCase();
    const nextCountry = countryCode || simulator.countryCode;
    const nextParty = partyId || simulator.partyId;

    if (!["CPO", "EMSP", "BOTH"].includes(nextRole)) {
      return res.status(400).json({ status: "ERROR", error: "Role must be CPO, EMSP, or BOTH." });
    }
    if (!/^[A-Z]{2}$/.test(nextCountry)) {
      return res.status(400).json({ status: "ERROR", error: "Country code must be two uppercase letters." });
    }
    if (!/^[A-Z]{3}$/.test(nextParty)) {
      return res.status(400).json({ status: "ERROR", error: "Party ID must be three uppercase letters." });
    }

    const isBothRole = nextRole === "BOTH" || allowDualRole;
    const requestedAssignTo = req.user?.isSuperAdmin && req.body?.assignToUserId ? String(req.body.assignToUserId).trim() : null;
    const ownerId = requestedAssignTo && (requestedAssignTo === "SUPER_ADMIN" || mongoose.isValidObjectId(requestedAssignTo))
      ? requestedAssignTo
      : getReqUserId(req);

    // Enforce per-user handshake permission, quota, and daily action limit
    const quota = await checkHandshakeQuota(req, isBothRole ? 2 : 1);
    if (!quota.allowed) {
      return res.status(403).json({ status: "ERROR", error: quota.error });
    }
    const actionCheck = await consumeUserAction(req, "canCreateHandshake", "create handshakes");
    if (!actionCheck.allowed) {
      return res.status(actionCheck.status || 403).json({ status: "ERROR", error: actionCheck.error });
    }

    const correlationId = crypto.randomUUID();

    // Generate a unique per-handshake inbound token (Token C) and register it BEFORE calling partner
    // so the partner's immediate callback to /ocpi/versions & /ocpi/2.2.1/details authenticates cleanly.
    const handshakeLocalToken = "SIM-" + crypto.randomUUID().replace(/-/g, "").toUpperCase();
    registerPendingHandshakeToken(handshakeLocalToken, isBothRole ? "BOTH" : nextRole, {
      correlationId,
      userId: ownerId,
    });
    state.localToken = handshakeLocalToken;

    simulator.role = isBothRole ? "BOTH" : nextRole;
    simulator.countryCode = nextCountry;
    simulator.partyId = nextParty;
    simulator.businessName = businessName || simulator.businessName;

    state.status = "CONNECTING";
    state.activeProfileId = null;
    state.lastError = null;
    state.partnerEndpoints = [];
    state.partnerLocationsUrl = null;

    log("Outgoing handshake started", { partnerVersionsUrl: cleanVersionsUrl, role: simulator.role, tokenHeaderFormat: requestedFormat });

    let useRawToken = requestedFormat === "raw";
    let versionsResult = null;
    let versions = null;

    // 1. Retrieve Versions list (with auto-fallback to RAW if Base64 fails with 2002/401/Auth failed)
    try {
      versionsResult = await trackedRequest("GET", cleanVersionsUrl, {
        headers: requestHeaders(cleanToken, correlationId, { raw: useRawToken }),
        timeout: 15000,
        userId: ownerId,
      });

      const resBody = versionsResult?.data;
      if (resBody && (resBody.status_code === 2002 || resBody.status_code === 2001)) {
        throw new Error(resBody.status_message || `Partner OCPI status ${resBody.status_code}`);
      }
      versions = unwrapOcpiResponse(versionsResult);
    } catch (firstErr) {
      const isAuthErr =
        firstErr.response?.status === 401 ||
        firstErr.response?.status === 403 ||
        firstErr.response?.data?.status_code === 2002 ||
        firstErr.response?.data?.status_code === 2001 ||
        /authorization failed/i.test(firstErr.message) ||
        /status 2002/i.test(firstErr.message);

      if (isAuthErr && requestedFormat === "auto" && !useRawToken) {
        log("Partner returned Authorization Failed (2002) with Base64 token. Auto-retrying with RAW token format...", {
          partnerVersionsUrl: cleanVersionsUrl,
        });
        useRawToken = true;
        try {
          versionsResult = await trackedRequest("GET", cleanVersionsUrl, {
            headers: requestHeaders(cleanToken, correlationId, { raw: true }),
            timeout: 15000,
            userId: ownerId,
          });
          const retryBody = versionsResult?.data;
          if (retryBody && (retryBody.status_code === 2002 || retryBody.status_code === 2001)) {
            throw new Error(retryBody.status_message || `Partner OCPI status ${retryBody.status_code}`);
          }
          versions = unwrapOcpiResponse(versionsResult);
          log("Auto-retry with RAW token succeeded!", { partnerVersionsUrl: cleanVersionsUrl });
        } catch (retryErr) {
          throw new Error(
            `Partner returned '2002 Authorization failed'. Both Base64 and Raw token formats were rejected by ${cleanVersionsUrl}. Please verify that token '${cleanToken.slice(0, 8)}...' is active in your partner's portal (e.g. ChargeCloud) and has not already been used or expired.`
          );
        }
      } else {
        throw firstErr;
      }
    }

    if (!Array.isArray(versions)) throw new Error("Partner returned an invalid versions list.");

    const selectedVersion = versions.find((item) => item.version === CONFIG.version || item.version === "2.2.1" || item.version === "2.2");
    if (!selectedVersion?.url) throw new Error("Partner does not advertise OCPI 2.2.1 or 2.2.");

    const detailsResult = await trackedRequest("GET", selectedVersion.url, {
      headers: requestHeaders(cleanToken, correlationId, { raw: useRawToken }),
      timeout: 15000,
      userId: ownerId,
    });
    const details = unwrapOcpiResponse(detailsResult);
    const endpoints = details.endpoints || [];
    const credentialsEndpoint = endpoints.find((item) => item.identifier === "credentials");
    if (!credentialsEndpoint?.url) throw new Error("Partner credentials endpoint was not found.");

    const registrationResult = await trackedRequest(
      "POST",
      credentialsEndpoint.url,
      {
        headers: requestHeaders(cleanToken, correlationId, { raw: useRawToken }),
        timeout: 15000,
        userId: ownerId,
      },
      {
        token: handshakeLocalToken,
        url: `${CONFIG.baseUrl}/ocpi/versions`,
        roles: localRoles(),
      }
    );

    const remoteCredentials = unwrapOcpiResponse(registrationResult);
    if (
      !remoteCredentials ||
      typeof remoteCredentials.token !== "string" ||
      !remoteCredentials.token ||
      typeof remoteCredentials.url !== "string" ||
      !remoteCredentials.url ||
      !Array.isArray(remoteCredentials.roles) ||
      remoteCredentials.roles.length === 0
    ) {
      throw new Error("Partner returned invalid credentials.");
    }

    state.remoteToken = remoteCredentials.token;
    state.remoteVersionsUrl = remoteCredentials.url;
    state.remoteCredentialsUrl = credentialsEndpoint.url;
    state.partnerRoles = remoteCredentials.roles;
    state.partnerEndpoints = endpoints;
    state.status = "CONNECTED";
    state.lastError = null;

    const remoteRoles = remoteCredentials.roles || [];
    const hasCpoRole = remoteRoles.some((r) => String(r.role).toUpperCase() === "CPO");
    const hasEmspRole = remoteRoles.some((r) => String(r.role).toUpperCase() === "EMSP");
    const isDualRole = hasCpoRole && hasEmspRole;

    const partnerName = remoteRoles[0]?.business_details?.name ||
      remoteRoles[1]?.business_details?.name ||
      businessName ||
      "Partner";

    const locationsSenderEp = endpoints.find(
      (item) => item.identifier === "locations" && (item.role === "SENDER" || !item.role)
    );
    const locationsReceiverEp = endpoints.find(
      (item) => item.identifier === "locations" && (item.role === "RECEIVER" || !item.role)
    );

    const finalTokenFormat = useRawToken ? "RAW" : "BASE64";
    const negotiatedVersion = String(selectedVersion.version || details.version || CONFIG.version || "2.2.1").trim();
    let activeProfileDoc = null;

    if (isBothRole) {
      // Dual-role handshake: advertise both CPO & EMSP roles/endpoints and create profiles for both roles
      // 1. Profile for Simulator as EMSP (targets Partner CPO)
      const emspProfile = await persistHandshakeToDb({
        userId: ownerId,
        role: "EMSP",
        ocpiVersion: negotiatedVersion,
        localToken: handshakeLocalToken,
        simulatorCountryCode: nextCountry,
        simulatorPartyId: nextParty,
        simulatorBusinessName: simulator.businessName,
        connectionName: `${partnerName} (as eMSP ➔ Partner CPO)`,
        partnerRoles: remoteCredentials.roles,
        remoteToken: remoteCredentials.token,
        remoteVersionsUrl: remoteCredentials.url,
        remoteCredentialsUrl: credentialsEndpoint.url,
        endpoints,
        partnerLocationsUrl: locationsSenderEp?.url || null,
        tokenHeaderFormat: finalTokenFormat,
      });

      // 2. Profile for Simulator as CPO (targets Partner EMSP)
      const cpoProfile = await persistHandshakeToDb({
        userId: ownerId,
        role: "CPO",
        ocpiVersion: negotiatedVersion,
        localToken: handshakeLocalToken,
        simulatorCountryCode: nextCountry,
        simulatorPartyId: nextParty,
        simulatorBusinessName: simulator.businessName,
        connectionName: `${partnerName} (as CPO ➔ Partner eMSP)`,
        partnerRoles: remoteCredentials.roles,
        remoteToken: remoteCredentials.token,
        remoteVersionsUrl: remoteCredentials.url,
        remoteCredentialsUrl: credentialsEndpoint.url,
        endpoints,
        partnerLocationsUrl: locationsReceiverEp?.url || null,
        tokenHeaderFormat: finalTokenFormat,
      });

      activeProfileDoc = nextRole === "CPO" ? cpoProfile : emspProfile;
      state.partnerLocationsUrl = nextRole === "CPO" ? (locationsReceiverEp?.url || null) : (locationsSenderEp?.url || null);
    } else {
      // Default: Strictly act only as the selected simulator role (creates exactly 1 connection profile)
      const targetRole = simulator.role;
      const targetLocUrl = targetRole === "EMSP" ? locationsSenderEp?.url : locationsReceiverEp?.url;
      const connectionName = `${partnerName} (as ${targetRole === "EMSP" ? "eMSP ➔ Partner CPO" : "CPO ➔ Partner eMSP"})`;

      activeProfileDoc = await persistHandshakeToDb({
        userId: ownerId,
        profileId: state.activeProfileId || null,
        role: targetRole,
        ocpiVersion: negotiatedVersion,
        localToken: handshakeLocalToken,
        simulatorCountryCode: nextCountry,
        simulatorPartyId: nextParty,
        simulatorBusinessName: simulator.businessName,
        connectionName,
        partnerRoles: remoteCredentials.roles,
        remoteToken: remoteCredentials.token,
        remoteVersionsUrl: remoteCredentials.url,
        remoteCredentialsUrl: credentialsEndpoint.url,
        endpoints,
        partnerLocationsUrl: targetLocUrl || null,
        tokenHeaderFormat: finalTokenFormat,
      });
      state.partnerLocationsUrl = targetLocUrl || null;
    }

    if (activeProfileDoc?._id) {
      state.activeProfileId = String(activeProfileDoc._id);
      // Link all handshake traffic logs (versions, details, credentials, and partner callbacks) to this profile
      try {
        if (getConnectionStatus() === "CONNECTED") {
          await OcpiApiLog.updateMany(
            { correlationId, $or: [{ profileId: null }, { profileId: { $exists: false } }] },
            { $set: { profileId: activeProfileDoc._id, userId: ownerId } }
          );
        }
        for (const entry of getMemoryLogs()) {
          if (entry.correlationId === correlationId && !entry.profileId) {
            entry.profileId = String(activeProfileDoc._id);
            entry.userId = ownerId;
          }
        }
      } catch (logLinkErr) {
        console.warn("[Handshake] Failed to backfill profileId on handshake logs:", logLinkErr.message);
      }
    }

    log("Credentials exchange completed", {
      role: simulator.role,
      isDualRole,
      allowDualRole,
      partnerRoles: remoteCredentials.roles.map(({ role, party_id, country_code }) => ({
        role,
        party_id,
        country_code,
      })),
      partnerLocationsUrl: state.partnerLocationsUrl,
    });

    const redirectUrl = nextRole === "BOTH"
      ? "/"
      : nextRole === "EMSP"
        ? `/emsp?profileId=${activeProfileDoc?._id || ""}`
        : `/cpo?profileId=${activeProfileDoc?._id || ""}`;

    return res.json({
      status: "CONNECTED",
      role: simulator.role,
      profileId: activeProfileDoc?._id ? String(activeProfileDoc._id) : null,
      isDualRole,
      allowDualRole: isBothRole,
      redirectUrl,
      version: CONFIG.version,
      partnerRoles: state.partnerRoles,
      locationsEndpointAvailable: Boolean(state.partnerLocationsUrl),
      message: isBothRole
        ? "Dual-role handshake successful! Sent both CPO & eMSP roles and endpoints, and created profiles for both roles."
        : "Credentials exchange completed successfully.",
    });
  } catch (error) {
    state.status = "ERROR";
    state.lastError = error.response?.data?.status_message || error.message || "Handshake failed";
    log("Handshake failed", { error: state.lastError, httpStatus: error.response?.status ?? null });
    return res.status(502).json({ status: "ERROR", error: state.lastError });
  }
});

// GET /api/status
router.get("/status", async (req, res) => {
  const ownerId = getReqUserId(req);
  if (getConnectionStatus() === "CONNECTED") {
    let profile = null;
    if (req.query.profileId) {
      profile = await assertProfileOwned(req, req.query.profileId);
      if (!profile) {
        return res.status(403).json({ status: "ERROR", error: "Forbidden: Connection profile not found or not owned by you." });
      }
    } else {
      const q = req.user?.isSuperAdmin ? {} : { ...buildTenantVisibilityFilter(ownerId) };
      if (req.query.role && ["EMSP", "CPO"].includes(String(req.query.role).toUpperCase())) {
        q.simulatorRole = String(req.query.role).toUpperCase();
      }
      profile = await OcpiConnectionProfile.findOne(q).sort({ updatedAt: -1 });
    }

    if (!profile) {
      return res.json({
        status: "DISCONNECTED",
        role: req.query.role ? String(req.query.role).toUpperCase() : "EMSP",
        version: CONFIG.version,
        countryCode: simulator.countryCode,
        partyId: simulator.partyId,
        businessName: simulator.businessName,
        partnerRoles: [],
        locationsEndpointAvailable: false,
        partnerLocationsUrl: null,
        remoteToken: null,
        remoteTokenBase64: null,
        remoteTokenHeader: null,
        localToken: null,
        bootstrapToken: CONFIG.inboundBootstrapToken,
        activeSimulatorToken: CONFIG.inboundBootstrapToken,
        activeSimulatorTokenBase64: encodeTokenForHeader(CONFIG.inboundBootstrapToken),
        activeSimulatorHeader: `Token ${encodeTokenForHeader(CONFIG.inboundBootstrapToken)}`,
        tokenPhase: "PRE_HANDSHAKE",
        remoteVersionsUrl: null,
        remoteCredentialsUrl: null,
        partnerEndpoints: [],
        lastError: null,
        database: { status: getConnectionStatus(), provider: "MongoDB" },
      });
    }

    const endpoints = await OcpiEndpoint.find({ profileId: profile._id }).lean();
    const activeToken = (profile.status === "CONNECTED" && profile.localToken)
      ? profile.localToken
      : (profile.bootstrapToken || CONFIG.inboundBootstrapToken);

    return res.json({
      status: profile.status || "DISCONNECTED",
      role: profile.simulatorRole || "EMSP",
      profileId: String(profile._id),
      version: CONFIG.version,
      countryCode: profile.simulatorCountryCode || simulator.countryCode,
      partyId: profile.simulatorPartyId || simulator.partyId,
      businessName: profile.simulatorBusinessName || simulator.businessName,
      partnerRoles: profile.partnerRoles || [],
      locationsEndpointAvailable: Boolean(profile.partnerLocationsUrl),
      partnerLocationsUrl: profile.partnerLocationsUrl || null,
      remoteToken: profile.remoteToken || null,
      remoteTokenBase64: profile.remoteToken ? encodeTokenForHeader(profile.remoteToken) : null,
      remoteTokenHeader: profile.remoteToken ? `Token ${encodeTokenForHeader(profile.remoteToken)}` : null,
      localToken: profile.localToken || null,
      bootstrapToken: profile.bootstrapToken || CONFIG.inboundBootstrapToken,
      activeSimulatorToken: activeToken,
      activeSimulatorTokenBase64: encodeTokenForHeader(activeToken),
      activeSimulatorHeader: `Token ${encodeTokenForHeader(activeToken)}`,
      tokenPhase: profile.status === "CONNECTED" ? "POST_HANDSHAKE" : "PRE_HANDSHAKE",
      remoteVersionsUrl: profile.remoteVersionsUrl || null,
      remoteCredentialsUrl: profile.remoteCredentialsUrl || null,
      partnerEndpoints: endpoints.map(({ identifier, role, url }) => ({ identifier, role, url })),
      lastError: profile.lastError || null,
      database: { status: getConnectionStatus(), provider: "MongoDB" },
    });
  }
  if (req.query.profileId) {
    await restoreStateFromDb(req.query.profileId);
  } else {
    if (req.query.role && ["EMSP", "CPO"].includes(String(req.query.role).toUpperCase())) {
      simulator.role = String(req.query.role).toUpperCase();
    }
    await restoreStateFromDb();
  }
  return res.json({
    status: state.status,
    role: simulator.role,
    version: CONFIG.version,
    countryCode: simulator.countryCode,
    partyId: simulator.partyId,
    businessName: simulator.businessName,
    partnerRoles: state.partnerRoles,
    locationsEndpointAvailable: Boolean(state.partnerLocationsUrl),
    partnerLocationsUrl: state.partnerLocationsUrl,
    remoteToken: state.remoteToken,
    remoteTokenBase64: state.remoteToken ? encodeTokenForHeader(state.remoteToken) : null,
    remoteTokenHeader: state.remoteToken ? `Token ${encodeTokenForHeader(state.remoteToken)}` : null,
    localToken: state.localToken || CONFIG.localToken,
    bootstrapToken: state.bootstrapToken || CONFIG.inboundBootstrapToken,
    activeSimulatorToken: getActiveSimulatorToken(),
    activeSimulatorTokenBase64: encodeTokenForHeader(getActiveSimulatorToken()),
    activeSimulatorHeader: `Token ${encodeTokenForHeader(getActiveSimulatorToken())}`,
    tokenPhase: state.status === "CONNECTED" ? "POST_HANDSHAKE" : "PRE_HANDSHAKE",
    remoteVersionsUrl: state.remoteVersionsUrl,
    remoteCredentialsUrl: state.remoteCredentialsUrl,
    partnerEndpoints: state.partnerEndpoints.map(({ identifier, role, url }) => ({
      identifier,
      role,
      url,
    })),
    lastError: state.lastError,
    database: {
      status: getConnectionStatus(),
      provider: "MongoDB",
    },
  });
});

// GET /api/connections
router.get("/connections", async (req, res) => {
  try {
    if (getConnectionStatus() !== "CONNECTED") {
      return res.json({
        total: 0,
        connections: [],
        databaseStatus: getConnectionStatus(),
      });
    }

    const ownerId = getReqUserId(req);
    const query = {};
    if (req.user?.isSuperAdmin) {
      const filterUser = req.query.userId ? String(req.query.userId).trim() : "ALL";
      if (filterUser && filterUser !== "ALL") {
        Object.assign(query, buildTenantVisibilityFilter(filterUser));
      }
    } else {
      Object.assign(query, buildTenantVisibilityFilter(ownerId));
    }
    if (req.query.role) query.simulatorRole = String(req.query.role).toUpperCase();
    const profiles = await OcpiConnectionProfile.find(query).sort({ updatedAt: -1 }).lean();
    const userMap = req.user?.isSuperAdmin ? await buildUserLookupMap() : new Map();
    const connections = [];

    for (const p of profiles) {
      const endpointsCount = await OcpiEndpoint.countDocuments({ profileId: p._id });
      const role = p.simulatorRole || "EMSP";
      const targetPartnerRole = role === "EMSP" ? "CPO" : "EMSP";
      const partner = (p.partnerRoles || []).find((r) => r.role === targetPartnerRole) || (p.partnerRoles || [])[0] || {};
      const allPartnerRoles = (p.partnerRoles || []).map((r) => r.role);
      const isDualRolePartner = allPartnerRoles.includes("CPO") && allPartnerRoles.includes("EMSP");

      const redirectUrl = role === "EMSP" ? `/emsp?profileId=${p._id}` : `/cpo?profileId=${p._id}`;

      const roleExplanation = role === "EMSP"
        ? "Simulator acts as eMSP ➔ Interacting with Partner CPO (pull locations, tariffs, send commands)"
        : "Simulator acts as CPO ➔ Interacting with Partner eMSP (manage locations, push sessions & CDRs)";

      const pUserId = String(p.userId || "SUPER_ADMIN");
      const ownerInfo = userMap.get(pUserId) || { username: pUserId, displayName: pUserId };
      const assignedIds = Array.isArray(p.assignedUserIds) ? p.assignedUserIds.map(String) : [];
      const assignedUsernames = assignedIds.map((uid) => (userMap.get(uid)?.username || uid));

      const simCountry = p.simulatorCountryCode || null;
      const simParty = p.simulatorPartyId || null;

      connections.push({
        id: String(p._id),
        userId: pUserId,
        assignedUserIds: assignedIds,
        assignedUsernames,
        ownerUsername: ownerInfo.username,
        ownerDisplayName: ownerInfo.displayName,
        name: p.name || `Partner (${role})`,
        ocpiVersion: p.ocpiVersion || "2.2.1",
        simulatorRole: role,
        simulatorCountryCode: simCountry,
        simulatorPartyId: simParty,
        simulatorParty: simCountry && simParty ? `${simCountry} / ${simParty}` : (simParty || null),
        simulatorBusinessName: p.simulatorBusinessName || null,
        targetPartnerRole,
        allPartnerRoles,
        isDualRolePartner,
        roleExplanation,
        connectionMode: p.connectionMode || "HANDSHAKE",
        status: p.status || "DISCONNECTED",
        partnerParty:
          (partner.country_code || "") +
          (partner.country_code && partner.party_id ? " / " : "") +
          (partner.party_id || ""),
        partnerName: partner.business_details?.name || "Partner",
        partnerRole: partner.role || targetPartnerRole,
        partnerRoles: p.partnerRoles || [],
        remoteVersionsUrl: p.remoteVersionsUrl || null,
        remoteCredentialsUrl: p.remoteCredentialsUrl || null,
        partnerLocationsUrl: p.partnerLocationsUrl || null,
        hasToken: Boolean(p.remoteToken),
        remoteToken: p.remoteToken || null,
        localToken: p.localToken || null,
        endpointsCount,
        lastHandshakeAt: p.lastHandshakeAt || p.updatedAt,
        updatedAt: p.updatedAt,
        redirectUrl,
      });
    }

    return res.json({
      total: connections.length,
      connections,
      databaseStatus: getConnectionStatus(),
    });
  } catch (err) {
    return res.status(500).json({ error: "Failed to list connections: " + err.message });
  }
});

// POST /api/connections/select - Switch active connection profile
router.post("/connections/select", async (req, res) => {
  const { profileId } = req.body || {};
  if (!profileId) {
    return res.status(400).json({ error: "profileId is required." });
  }
  try {
    const owned = await assertProfileOwned(req, profileId);
    if (!owned) {
      return res.status(403).json({ error: "Forbidden: Connection profile not found or not owned by you." });
    }
    await restoreStateFromDb(profileId);
    return res.json({
      success: true,
      activeProfileId: state.activeProfileId,
      status: state.status,
      role: simulator.role,
      partnerRoles: state.partnerRoles,
      endpointsCount: state.partnerEndpoints?.length || 0,
    });
  } catch (err) {
    return res.status(500).json({ error: "Failed to select connection: " + err.message });
  }
});

// PUT /api/connections/:id/identity - Update saved Simulator Country Code / Party ID / Business Name on a handshake
router.put("/connections/:id/identity", async (req, res) => {
  const { id } = req.params;
  const owned = await assertProfileOwned(req, id);
  if (!owned) {
    return res.status(403).json({ success: false, error: "Forbidden: Connection profile not found or not accessible." });
  }
  const cc = String(req.body?.simulatorCountryCode || owned.simulatorCountryCode || "IN").trim().toUpperCase();
  const pid = String(req.body?.simulatorPartyId || "").trim().toUpperCase();
  const bname = req.body?.simulatorBusinessName !== undefined ? String(req.body.simulatorBusinessName).trim() : owned.simulatorBusinessName;
  if (!/^[A-Z]{2}$/.test(cc)) {
    return res.status(400).json({ success: false, error: "Country code must be 2 uppercase letters (e.g. IN)." });
  }
  if (!/^[A-Z0-9]{3}$/.test(pid)) {
    return res.status(400).json({ success: false, error: "Party ID must be 3 uppercase alphanumeric characters (e.g. HUC, HUE, KAM, CZS)." });
  }
  try {
    owned.simulatorCountryCode = cc;
    owned.simulatorPartyId = pid;
    if (bname) owned.simulatorBusinessName = bname;
    await owned.save();
    return res.json({
      success: true,
      message: `Updated Simulator Party ID to ${cc} / ${pid}.`,
      simulatorCountryCode: cc,
      simulatorPartyId: pid,
      simulatorParty: `${cc} / ${pid}`,
    });
  } catch (err) {
    return res.status(500).json({ success: false, error: "Failed to update identity: " + err.message });
  }
});

// PUT /api/connections/:id/assign - Super Admin assigns/shares a handshake with one or multiple users
router.put("/connections/:id/assign", async (req, res) => {
  if (!req.user?.isSuperAdmin) {
    return res.status(403).json({ success: false, error: "Forbidden: Only Super Admin can assign handshakes." });
  }
  const { id } = req.params;
  if (!mongoose.isValidObjectId(id)) {
    return res.status(400).json({ success: false, error: "Invalid handshake profile ID." });
  }
  try {
    const profile = await OcpiConnectionProfile.findById(id);
    if (!profile) return res.status(404).json({ success: false, error: "Handshake connection not found." });

    // Multi-user sharing mode: { assignedUserIds: [...] }
    if (Array.isArray(req.body?.assignedUserIds)) {
      const cleanIds = [...new Set(req.body.assignedUserIds.map(String).filter((uid) => mongoose.isValidObjectId(uid)))];
      profile.assignedUserIds = cleanIds;
      await profile.save();
      await backfillUnlinkedHandshakeLogs([profile]);
      return res.json({
        success: true,
        message: cleanIds.length
          ? `Handshake '${profile.name}' shared with ${cleanIds.length} user(s).`
          : `Cleared shared user assignments on '${profile.name}'.`,
        profileId: String(profile._id),
        assignedUserIds: cleanIds,
      });
    }

    // Single-owner transfer mode (backward compatible): { userId }
    const targetUserId = String(req.body?.userId || "").trim();
    if (!targetUserId || (targetUserId !== "SUPER_ADMIN" && !mongoose.isValidObjectId(targetUserId))) {
      return res.status(400).json({ success: false, error: "Valid assignedUserIds array or userId is required." });
    }
    let targetLabel = "Super Admin";
    if (targetUserId !== "SUPER_ADMIN") {
      const targetUser = await User.findById(targetUserId).lean();
      if (!targetUser) return res.status(404).json({ success: false, error: "Target user not found." });
      targetLabel = targetUser.displayName || targetUser.username;
    }

    profile.userId = targetUserId;
    await profile.save();

    await Promise.all([
      OcpiEndpoint.updateMany({ profileId: profile._id }, { $set: { userId: targetUserId } }),
      OcpiEmspLocation.updateMany({ connectionProfileId: profile._id }, { $set: { userId: targetUserId } }),
      OcpiEmspTariff.updateMany({ connectionProfileId: profile._id }, { $set: { userId: targetUserId } }),
      OcpiEmspSession.updateMany({ connectionProfileId: profile._id }, { $set: { userId: targetUserId } }),
      OcpiEmspCdr.updateMany({ connectionProfileId: profile._id }, { $set: { userId: targetUserId } }),
      OcpiApiLog.updateMany({ profileId: profile._id }, { $set: { userId: targetUserId } }),
    ]);

    return res.json({
      success: true,
      message: `Handshake '${profile.name}' assigned to ${targetLabel}.`,
      profileId: String(profile._id),
      userId: targetUserId,
    });
  } catch (err) {
    return res.status(500).json({ success: false, error: "Failed to assign handshake: " + err.message });
  }
});

// DELETE /api/connections/:id - Delete a connection profile and scoped data
router.delete("/connections/:id", async (req, res) => {
  const { id } = req.params;
  try {
    const actionCheck = await consumeUserAction(req, "canDeleteHandshake", "delete handshakes");
    if (!actionCheck.allowed) {
      return res.status(actionCheck.status || 403).json({ error: actionCheck.error });
    }
    const owned = await assertProfileOwned(req, id);
    if (!owned) {
      return res.status(403).json({ error: "Forbidden: Connection profile not found or not owned by you." });
    }
    if (!req.user?.isSuperAdmin && String(owned.userId || "SUPER_ADMIN") !== getReqUserId(req)) {
      return res.status(403).json({ error: "Forbidden: You cannot delete a handshake assigned to you by an administrator." });
    }
    const result = await deleteEmspHandshake(id);
    return res.json(result);
  } catch (err) {
    const status = err.message.includes("not found") ? 404 : (err.message.includes("Invalid") ? 400 : 500);
    return res.status(status).json({ error: err.message });
  }
});

// DELETE /api/emsp/handshake/:connectionProfileId - Complete EMSP Connection Cleanup
router.delete("/emsp/handshake/:connectionProfileId", async (req, res) => {
  const { connectionProfileId } = req.params;
  try {
    const actionCheck = await consumeUserAction(req, "canDeleteHandshake", "delete handshakes");
    if (!actionCheck.allowed) {
      return res.status(actionCheck.status || 403).json({ error: actionCheck.error });
    }
    const owned = await assertProfileOwned(req, connectionProfileId);
    if (!owned) {
      return res.status(403).json({ error: "Forbidden: Connection profile not found or not owned by you." });
    }
    if (!req.user?.isSuperAdmin && String(owned.userId || "SUPER_ADMIN") !== getReqUserId(req)) {
      return res.status(403).json({ error: "Forbidden: You cannot delete a handshake assigned to you by an administrator." });
    }
    const result = await deleteEmspHandshake(connectionProfileId);
    return res.json(result);
  } catch (err) {
    const status = err.message.includes("not found") ? 404 : (err.message.includes("Invalid") ? 400 : 500);
    return res.status(status).json({ error: err.message });
  }
});

/* -------------------------------------------------------------------------- */
/* eMSP CLIENT ACTIONS & DATA ACCESS                                          */
/* -------------------------------------------------------------------------- */

// Ownership + action permission guard for /emsp/* routes
router.use("/emsp", async (req, res, next) => {
  if (req.path === "/handshake" || req.path.startsWith("/handshake/")) return next();
  const pid = req.body?.profileId || req.query?.profileId;
  if (pid) {
    const owned = await assertProfileOwned(req, pid);
    if (!owned) {
      return res.status(403).json({ error: "Forbidden: Connection profile not found or not assigned to you." });
    }
  }
  if (req.method === "POST" && (req.path.endsWith("/locations/pull") || req.path.endsWith("/tariffs/pull"))) {
    const check = await consumeUserAction(req, "canPullEmspData", "pull CPO locations/tariffs");
    if (!check.allowed) return res.status(check.status || 403).json({ error: check.error });
  }
  if (req.method === "POST" && req.path.startsWith("/commands/")) {
    const check = await consumeUserAction(req, "canRunCommands", "send START/STOP session commands");
    if (!check.allowed) return res.status(check.status || 403).json({ error: check.error });
  }
  return next();
});

// POST /api/emsp/handshake - Dedicated EMSP Handshake endpoint
router.post("/emsp/handshake", async (req, res) => {
  try {
    const {
      profileId,
      connectionName,
      partnerVersionsUrl,
      bootstrapToken,
      countryCode,
      partyId,
      businessName,
      tokenHeaderFormat,
      supportDualRole,
    } = req.body || {};

    const quota = await checkHandshakeQuota(req, supportDualRole ? 2 : 1);
    if (!quota.allowed) {
      return res.status(403).json({ status: "ERROR", error: quota.error });
    }

    const result = await performEmspHandshake({
      userId: getReqUserId(req),
      profileId,
      connectionName,
      partnerVersionsUrl,
      bootstrapToken,
      countryCode,
      partyId,
      businessName,
      tokenHeaderFormat,
      supportDualRole: Boolean(supportDualRole),
    });
    return res.json(result);
  } catch (err) {
    state.status = "ERROR";
    state.lastError = err.response?.data?.status_message || err.message || "Handshake failed";
    log("EMSP handshake failed", { error: state.lastError });
    return res.status(502).json({ status: "ERROR", error: state.lastError });
  }
});

// POST /api/emsp/tariffs/pull - Pull tariffs from connected CPO
router.post("/api/emsp/tariffs/pull", async (req, res) => {
  const profileId = req.body?.profileId || req.query?.profileId || state.activeProfileId;
  if (!profileId) {
    return res.status(400).json({ error: "A valid connectionProfileId is required. Please select or connect a profile." });
  }
  try {
    const result = await pullTariffsFromCpo(profileId, getReqUserId(req));
    return res.json(result);
  } catch (err) {
    const msg = err.response?.data?.status_message || err.message || "Pull tariffs failed";
    return res.status(502).json({ error: msg, httpStatus: err.response?.status ?? null });
  }
});

// Alias for convenience: /api/emsp/tariffs/pull
router.post("/emsp/tariffs/pull", async (req, res) => {
  const profileId = req.body?.profileId || req.query?.profileId || state.activeProfileId;
  if (!profileId) {
    return res.status(400).json({ error: "A valid connectionProfileId is required. Please select or connect a profile." });
  }
  try {
    const result = await pullTariffsFromCpo(profileId, getReqUserId(req));
    return res.json(result);
  } catch (err) {
    const msg = err.response?.data?.status_message || err.message || "Pull tariffs failed";
    return res.status(502).json({ error: msg, httpStatus: err.response?.status ?? null });
  }
});

// GET /api/emsp/tariffs - List stored tariffs scoped by connectionProfileId
router.get("/emsp/tariffs", async (req, res) => {
  const profileId = req.query?.profileId || state.activeProfileId;
  if (!profileId) {
    return res.json({ count: 0, tariffs: [] });
  }
  try {
    const tariffs = await OcpiEmspTariff.find({ connectionProfileId: profileId })
      .sort({ last_updated: -1 })
      .lean();
    return res.json({ count: tariffs.length, tariffs });
  } catch (err) {
    return res.status(500).json({ error: "Failed to list tariffs: " + err.message });
  }
});

// POST /api/emsp/locations/pull - Pull locations from connected CPO
router.post("/api/emsp/locations/pull", async (req, res) => {
  const profileId = req.body?.profileId || req.query?.profileId || state.activeProfileId;
  if (!profileId) {
    return res.status(400).json({ error: "A valid connectionProfileId is required. Please select or connect a profile." });
  }
  try {
    const result = await pullLocationsFromCpo(profileId, getReqUserId(req));
    return res.json(result);
  } catch (err) {
    const msg = err.response?.data?.status_message || err.message || "Pull locations failed";
    return res.status(502).json({ error: msg, httpStatus: err.response?.status ?? null });
  }
});

// Alias for convenience: /api/emsp/locations/pull
router.post("/emsp/locations/pull", async (req, res) => {
  const profileId = req.body?.profileId || req.query?.profileId || state.activeProfileId;
  if (!profileId) {
    return res.status(400).json({ error: "A valid connectionProfileId is required. Please select or connect a profile." });
  }
  try {
    const result = await pullLocationsFromCpo(profileId, getReqUserId(req));
    return res.json(result);
  } catch (err) {
    const msg = err.response?.data?.status_message || err.message || "Pull locations failed";
    return res.status(502).json({ error: msg, httpStatus: err.response?.status ?? null });
  }
});

// GET /api/emsp/locations - List stored locations scoped by connectionProfileId
router.get("/emsp/locations", async (req, res) => {
  const profileId = req.query?.profileId || state.activeProfileId;
  if (!profileId) {
    return res.json({ count: 0, locations: [] });
  }
  try {
    const locations = await OcpiEmspLocation.find({ connectionProfileId: profileId })
      .sort({ last_updated: -1 })
      .lean();
    return res.json({ count: locations.length, locations });
  } catch (err) {
    return res.status(500).json({ error: "Failed to list locations: " + err.message });
  }
});

// DELETE /api/emsp/locations - Remove ALL stored (pulled) locations for a connection profile
router.delete("/emsp/locations", async (req, res) => {
  const profileId = req.query?.profileId || req.body?.profileId || state.activeProfileId;
  if (!profileId) return res.status(400).json({ error: "profileId is required." });
  try {
    const result = await OcpiEmspLocation.deleteMany({ connectionProfileId: profileId });
    return res.json({ success: true, deleted: result.deletedCount || 0 });
  } catch (err) {
    return res.status(500).json({ error: "Failed to delete locations: " + err.message });
  }
});

// DELETE /api/emsp/locations/:id - Remove a single stored (pulled) location
router.delete("/emsp/locations/:id", async (req, res) => {
  const profileId = req.query?.profileId || req.body?.profileId || state.activeProfileId;
  if (!profileId) return res.status(400).json({ error: "profileId is required." });
  try {
    const result = await OcpiEmspLocation.deleteOne({ connectionProfileId: profileId, id: req.params.id });
    if (!result.deletedCount) return res.status(404).json({ error: `Location '${req.params.id}' not found.` });
    return res.json({ success: true, deleted: 1 });
  } catch (err) {
    return res.status(500).json({ error: "Failed to delete location: " + err.message });
  }
});

// POST /api/emsp/commands/start - Trigger START_SESSION command
router.post("/emsp/commands/start", async (req, res) => {
  const { profileId, locationId, evseUid, connectorId, token } = req.body || {};
  const targetProfileId = profileId || state.activeProfileId;
  if (!targetProfileId) {
    return res.status(400).json({ error: "profileId is required." });
  }
  try {
    const result = await sendStartSessionCommand({
      profileId: targetProfileId,
      locationId,
      evseUid,
      connectorId,
      token,
      userId: getReqUserId(req),
    });
    return res.json(result);
  } catch (err) {
    const msg = err.response?.data?.status_message || err.message || "START_SESSION failed";
    return res.status(502).json({ error: msg, httpStatus: err.response?.status ?? null });
  }
});

// POST /api/emsp/commands/stop - Trigger STOP_SESSION command
router.post("/emsp/commands/stop", async (req, res) => {
  const { profileId, sessionId } = req.body || {};
  const targetProfileId = profileId || state.activeProfileId;
  if (!targetProfileId) {
    return res.status(400).json({ error: "profileId is required." });
  }
  if (!sessionId) {
    return res.status(400).json({ error: "sessionId is required." });
  }
  try {
    const result = await sendStopSessionCommand({
      profileId: targetProfileId,
      sessionId,
      userId: getReqUserId(req),
    });
    return res.json(result);
  } catch (err) {
    const msg = err.response?.data?.status_message || err.message || "STOP_SESSION failed";
    return res.status(502).json({ error: msg, httpStatus: err.response?.status ?? null });
  }
});

// GET /api/emsp/sessions - List stored sessions scoped by connectionProfileId
router.get("/emsp/sessions", async (req, res) => {
  const profileId = req.query?.profileId || state.activeProfileId;
  if (!profileId) {
    return res.json({ count: 0, sessions: [] });
  }
  try {
    const sessions = await OcpiEmspSession.find({ connectionProfileId: profileId })
      .sort({ last_updated: -1, updatedAt: -1 })
      .lean();
    return res.json({ count: sessions.length, sessions });
  } catch (err) {
    return res.status(500).json({ error: "Failed to list sessions: " + err.message });
  }
});

// GET /api/emsp/cdrs - List stored CDRs scoped by connectionProfileId
router.get("/emsp/cdrs", async (req, res) => {
  const profileId = req.query?.profileId || state.activeProfileId;
  if (!profileId) {
    return res.json({ count: 0, cdrs: [] });
  }
  try {
    const cdrs = await OcpiEmspCdr.find({ connectionProfileId: profileId })
      .sort({ last_updated: -1, updatedAt: -1 })
      .lean();
    return res.json({ count: cdrs.length, cdrs });
  } catch (err) {
    return res.status(500).json({ error: "Failed to list CDRs: " + err.message });
  }
});

/* -------------------------------------------------------------------------- */
/* eMSP CLIENT ACTIONS                                                        */
/* -------------------------------------------------------------------------- */

// GET /api/locations (fetch locations from connected CPO)
router.get("/locations", async (req, res) => {
  const profileId = req.query.profileId;
  if (profileId) {
    await restoreStateFromDb(profileId);
  } else {
    if (simulator.role !== "EMSP") simulator.role = "EMSP";
    if (state.status !== "CONNECTED" || !state.remoteToken || !state.partnerLocationsUrl) {
      await restoreStateFromDb();
    }
  }

  if (state.status !== "CONNECTED" || !state.remoteToken) {
    return res.status(409).json({
      error: "No handshake token is available. Please complete the handshake or seed the profile first.",
    });
  }
  if (!state.partnerLocationsUrl) {
    return res.status(404).json({ error: "Partner did not advertise a Locations SENDER endpoint." });
  }

  try {
    const result = await trackedRequest("GET", state.partnerLocationsUrl, {
      headers: { ...requestHeaders(state.remoteToken, crypto.randomUUID()), "X-Limit": "100" },
      timeout: 20000,
    });
    const locations = unwrapOcpiResponse(result);
    if (!Array.isArray(locations)) {
      throw new Error("Partner returned an unexpected Locations response; expected an array.");
    }
    return res.json({
      endpoint: state.partnerLocationsUrl,
      count: locations.length,
      locations,
      pagination: {
        link: result.headers.link || null,
        xTotalCount: result.headers["x-total-count"] || null,
        xLimit: result.headers["x-limit"] || null,
      },
    });
  } catch (error) {
    const message = error.response?.data?.status_message || error.message || "Locations request failed";
    state.lastError = message;
    return res.status(502).json({
      error: message,
      httpStatus: error.response?.status ?? null,
      ocpiStatus: error.response?.data?.status_code ?? null,
    });
  }
});

// POST /api/locations/direct (direct bypass fetch)
router.post("/locations/direct", async (req, res) => {
  const { endpoint, token, limit = 100 } = req.body || {};
  if (simulator.role !== "EMSP") {
    return res.status(409).json({ error: "Switch the simulator role to eMSP to fetch Locations." });
  }
  if (typeof endpoint !== "string" || !endpoint.trim() || typeof token !== "string" || !token.trim()) {
    return res.status(400).json({ error: "A direct Locations endpoint and OCPI token are required." });
  }

  let parsedUrl;
  try {
    parsedUrl = new URL(endpoint.trim());
    if (!["http:", "https:"].includes(parsedUrl.protocol)) {
      throw new Error("Only HTTP/HTTPS URLs are supported.");
    }
  } catch (error) {
    return res.status(400).json({ error: `Invalid Locations endpoint URL: ${error.message}` });
  }

  try {
    const correlationId = crypto.randomUUID();
    const result = await trackedRequest("GET", parsedUrl.toString(), {
      headers: {
        ...requestHeaders(token.trim(), correlationId),
        "X-Limit": String(Math.min(Math.max(Number(limit) || 100, 1), 1000)),
      },
      timeout: 20000,
    });

    let locations;
    if (result.data && typeof result.data === "object" && "status_code" in result.data) {
      if (result.data.status_code !== 1000) {
        throw new Error(result.data.status_message || `OCPI status ${result.data.status_code}`);
      }
      locations = result.data.data;
    } else {
      locations = result.data;
    }
    if (!Array.isArray(locations)) {
      throw new Error("Unexpected Locations response: expected an array in data or a raw array.");
    }

    state.partnerLocationsUrl = parsedUrl.toString();
    state.lastError = null;

    await persistDirectLocationProfile({
      role: simulator.role,
      endpoint: parsedUrl.toString(),
      token: token.trim(),
    });

    return res.json({
      mode: "DIRECT_BYPASS",
      endpoint: parsedUrl.toString(),
      count: locations.length,
      locations,
      pagination: {
        link: result.headers.link || null,
        xTotalCount: result.headers["x-total-count"] || null,
        xLimit: result.headers["x-limit"] || null,
      },
    });
  } catch (error) {
    const message =
      error.response?.data?.status_message ||
      error.response?.data?.message ||
      error.message ||
      "Locations request failed";
    state.lastError = message;
    return res.status(error.response?.status || 502).json({
      error: message,
      httpStatus: error.response?.status ?? null,
      ocpiStatus: error.response?.data?.status_code ?? null,
    });
  }
});

// POST /api/commands/send (trigger outbound command to partner CPO)
router.post("/commands/send", async (req, res) => {
  const { command, endpoint, token, payload } = req.body || {};
  if (!command || !endpoint || !token) {
    return res.status(400).json({ error: "command, endpoint, and token are required." });
  }

  try {
    const correlationId = crypto.randomUUID();
    const result = await trackedRequest("POST", endpoint, {
      headers: requestHeaders(token, correlationId),
      timeout: 15000,
    }, payload || {});

    return res.json({
      success: true,
      command,
      response: result.data,
    });
  } catch (error) {
    return res.status(502).json({
      error: error.response?.data?.status_message || error.message,
      httpStatus: error.response?.status ?? null,
    });
  }
});

/* -------------------------------------------------------------------------- */
/* CPO DATA MANAGEMENT & BUILDER                                              */
/* -------------------------------------------------------------------------- */

// GET /api/cpo/config
router.get("/cpo/config", (req, res) => {
  return res.json({
    role: "CPO",
    countryCode: simulator.countryCode,
    partyId: simulator.partyId,
    businessName: simulator.businessName,
    version: CONFIG.version,
    baseUrl: CONFIG.baseUrl,
    localToken: state.localToken || CONFIG.localToken,
    bootstrapToken: state.bootstrapToken || CONFIG.inboundBootstrapToken,
    activeSimulatorToken: getActiveSimulatorToken(),
    tokenPhase: state.status === "CONNECTED" ? "POST_HANDSHAKE" : "PRE_HANDSHAKE",
    databaseStatus: getConnectionStatus(),
  });
});

// GET /api/cpo/locations
router.get("/cpo/locations", async (req, res) => {
  try {
    const ownerId = getReqUserId(req);
    let locations = [];
    const filter = {};
    if (req.user?.isSuperAdmin) {
      const filterUser = req.query.userId ? String(req.query.userId).trim() : "ALL";
      if (filterUser && filterUser !== "ALL") {
        const userProfiles = getConnectionStatus() === "CONNECTED"
          ? await OcpiConnectionProfile.find(buildTenantVisibilityFilter(filterUser)).select("_id").lean()
          : [];
        const userProfileIds = userProfiles.map((p) => p._id);
        Object.assign(filter, {
          $or: [
            { userId: filterUser },
            { assignedUserIds: filterUser },
            ...(userProfileIds.length ? [{ connectionProfileId: { $in: userProfileIds } }] : []),
          ],
        });
      }
    } else {
      const accessibleProfiles = getConnectionStatus() === "CONNECTED"
        ? await OcpiConnectionProfile.find(buildTenantVisibilityFilter(ownerId)).select("_id").lean()
        : [];
      const accessibleProfileIds = accessibleProfiles.map((p) => p._id);
      Object.assign(filter, {
        $or: [
          { userId: ownerId },
          { assignedUserIds: ownerId },
          ...(accessibleProfileIds.length ? [{ connectionProfileId: { $in: accessibleProfileIds } }] : []),
        ],
      });
    }
    if (req.query.profileId && mongoose.isValidObjectId(req.query.profileId)) {
      filter.connectionProfileId = req.query.profileId;
    }
    if (getConnectionStatus() === "CONNECTED") {
      const userMap = req.user?.isSuperAdmin ? await buildUserLookupMap() : new Map();
      const docs = await OcpiLocation.find(filter).sort({ updatedAt: -1 }).lean();
      const profileIds = [...new Set(docs.map((d) => d.connectionProfileId).filter(Boolean).map(String))];
      const profileNameMap = new Map();
      if (profileIds.length) {
        const profs = await OcpiConnectionProfile.find({ _id: { $in: profileIds } }).select("name").lean();
        for (const p of profs) {
          profileNameMap.set(String(p._id), p.name || null);
        }
      }
      locations = docs.map((doc) => {
        const uid = String(doc.userId || "SUPER_ADMIN");
        const ownerInfo = userMap.get(uid) || { username: uid, displayName: uid };
        const assignedIds = Array.isArray(doc.assignedUserIds) ? doc.assignedUserIds.map(String) : [];
        const assignedUsernames = assignedIds.map((id) => (userMap.get(id)?.username || id));
        const cpId = doc.connectionProfileId ? String(doc.connectionProfileId) : null;
        return {
          ...toCleanOcpiLocation(doc),
          userId: uid,
          assignedUserIds: assignedIds,
          assignedUsernames,
          ownerUsername: ownerInfo.username,
          ownerDisplayName: ownerInfo.displayName,
          connectionProfileId: cpId,
          connectionProfileName: cpId ? (profileNameMap.get(cpId) || null) : null,
          mongoId: doc._id.toString(),
          createdAt: doc.createdAt,
          updatedAt: doc.updatedAt,
        };
      });
    } else {
      locations = Array.from(memoryLocations.values()).map((loc) => ({
        ...toCleanOcpiLocation(loc),
        connectionProfileId: loc.connectionProfileId ? String(loc.connectionProfileId) : null,
        mongoId: null,
      }));
    }
    return res.json({ success: true, count: locations.length, locations });
  } catch (err) {
    return res.status(500).json({ error: "Failed to list locations: " + err.message });
  }
});

// GET /api/cpo/locations/:id
router.get("/cpo/locations/:id", async (req, res) => {
  try {
    const ownerId = getReqUserId(req);
    const { id } = req.params;
    let location = null;
    if (getConnectionStatus() === "CONNECTED") {
      let locFilter = { id };
      if (!req.user?.isSuperAdmin) {
        const accessibleProfiles = await OcpiConnectionProfile.find(buildTenantVisibilityFilter(ownerId)).select("_id").lean();
        const accessibleProfileIds = accessibleProfiles.map((p) => p._id);
        locFilter = {
          id,
          $or: [
            { userId: ownerId },
            { assignedUserIds: ownerId },
            ...(accessibleProfileIds.length ? [{ connectionProfileId: { $in: accessibleProfileIds } }] : []),
          ],
        };
      }
      const doc = await OcpiLocation.findOne(locFilter).lean();
      if (doc) {
        location = {
          ...toCleanOcpiLocation(doc),
          connectionProfileId: doc.connectionProfileId ? String(doc.connectionProfileId) : null,
          mongoId: doc._id.toString(),
        };
      }
    } else {
      const mem = memoryLocations.get(id);
      if (mem) {
        location = {
          ...toCleanOcpiLocation(mem),
          connectionProfileId: mem.connectionProfileId ? String(mem.connectionProfileId) : null,
          mongoId: null,
        };
      }
    }

    if (!location) return res.status(404).json({ error: `Location '${id}' not found.` });
    return res.json({ success: true, location });
  } catch (err) {
    return res.status(500).json({ error: "Failed to get location: " + err.message });
  }
});

// POST /api/cpo/locations (create location)
router.post(["/cpo/locations", "/api/cpo/locations"], async (req, res) => {
  try {
    const requestedAssignTo = req.user?.isSuperAdmin && req.body?.assignToUserId ? String(req.body.assignToUserId).trim() : null;
    const ownerId = requestedAssignTo && (requestedAssignTo === "SUPER_ADMIN" || mongoose.isValidObjectId(requestedAssignTo))
      ? requestedAssignTo
      : getReqUserId(req);
    const locQuota = await checkCpoLocationQuota(req);
    if (!locQuota.allowed) {
      return res.status(403).json({ error: locQuota.error });
    }
    const actionCheck = await consumeUserAction(req, "canCreateLocation", "create CPO locations");
    if (!actionCheck.allowed) {
      return res.status(actionCheck.status || 403).json({ error: actionCheck.error });
    }
    const payload = req.body || {};
    delete payload.assignToUserId;
    payload.userId = ownerId;

    // Normalize defaults before validation
    payload.country_code = (payload.country_code || simulator.countryCode || "IN").toUpperCase().trim();
    payload.party_id = (payload.party_id || simulator.partyId || "CZK").toUpperCase().trim();
    if (payload.country) payload.country = payload.country.toUpperCase().trim();
    if (!payload.time_zone) payload.time_zone = "Asia/Kolkata";

    if (payload.coordinates) {
      if (payload.coordinates.latitude !== undefined && payload.coordinates.latitude !== null) {
        payload.coordinates.latitude = String(payload.coordinates.latitude).trim();
      }
      if (payload.coordinates.longitude !== undefined && payload.coordinates.longitude !== null) {
        payload.coordinates.longitude = String(payload.coordinates.longitude).trim();
      }
    }

    const validation = validateLocationPayload(payload);
    if (!validation.valid && !validation.isValid) {
      return res.status(400).json({ error: "Validation failed", errors: validation.errors });
    }

    if (!payload.id || !payload.id.trim()) {
      payload.id = `LOC-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
    } else {
      payload.id = payload.id.trim();
    }

    payload.publish = payload.publish !== false;
    payload.last_updated = new Date().toISOString();

    if (Array.isArray(payload.evses)) {
      payload.evses.forEach((evse, idx) => {
        if (!evse.uid) evse.uid = `EVSE-${idx + 1}`;
        if (!evse.coordinates || !evse.coordinates.latitude || !evse.coordinates.longitude) {
          if (payload.coordinates && payload.coordinates.latitude && payload.coordinates.longitude) {
            evse.coordinates = {
              latitude: String(payload.coordinates.latitude),
              longitude: String(payload.coordinates.longitude)
            };
          }
        }
        if (Array.isArray(evse.connectors)) {
          evse.connectors.forEach((conn, cIdx) => {
            if (!conn.id) conn.id = `CONN-${cIdx + 1}`;
            conn.last_updated = new Date().toISOString();
          });
        }
        evse.last_updated = new Date().toISOString();
      });
    }

    // Save inline tariff if provided alongside the location
    if (payload.inlineTariff && payload.inlineTariff.id) {
      try {
        const t = payload.inlineTariff;
        t.userId = ownerId;
        t.country_code = payload.country_code;
        t.party_id = payload.party_id;
        t.last_updated = new Date().toISOString();
        t.price_summary = formatPriceSummary(t);
        if (getConnectionStatus() === "CONNECTED") {
          await OcpiTariff.findOneAndUpdate({ userId: ownerId, id: t.id }, t, { upsert: true, new: true });
        }
        memoryTariffs.set(t.id, t);
      } catch (tariffErr) {
        console.warn("[Location] Failed to save inline tariff:", tariffErr.message);
      }
      delete payload.inlineTariff;
    }

    if (payload.connectionProfileId && !mongoose.isValidObjectId(payload.connectionProfileId)) {
      payload.connectionProfileId = null;
    } else if (!payload.connectionProfileId) {
      payload.connectionProfileId = null;
    }

    if (getConnectionStatus() === "CONNECTED") {
      const existing = await OcpiLocation.findOne({ userId: ownerId, id: payload.id });
      if (existing) {
        return res.status(409).json({ error: `Location with ID '${payload.id}' already exists.` });
      }
      const doc = new OcpiLocation(payload);
      await doc.save();
    }
    memoryLocations.set(payload.id, JSON.parse(JSON.stringify(payload)));

    return res.status(201).json({
      success: true,
      message: `Location '${payload.id}' created successfully.`,
      locationId: payload.id,
      location: {
        ...toCleanOcpiLocation(payload),
        connectionProfileId: payload.connectionProfileId,
      },
    });
  } catch (err) {
    return res.status(500).json({ error: "Failed to create location: " + err.message });
  }
});

// PUT /api/cpo/locations/:id (update location)
router.put(["/cpo/locations/:id", "/api/cpo/locations/:id"], async (req, res) => {
  try {
    const ownerId = getReqUserId(req);
    const { id } = req.params;
    const payload = req.body || {};
    payload.userId = ownerId;
    payload.id = id;
    payload.last_updated = new Date().toISOString();

    if (Array.isArray(payload.evses)) {
      payload.evses.forEach((evse, idx) => {
        if (!evse.uid) evse.uid = `EVSE-${idx + 1}`;
        if (!evse.coordinates || !evse.coordinates.latitude || !evse.coordinates.longitude) {
          if (payload.coordinates && payload.coordinates.latitude && payload.coordinates.longitude) {
            evse.coordinates = {
              latitude: String(payload.coordinates.latitude),
              longitude: String(payload.coordinates.longitude)
            };
          }
        }
        if (Array.isArray(evse.connectors)) {
          evse.connectors.forEach((conn, cIdx) => {
            if (!conn.id) conn.id = `CONN-${cIdx + 1}`;
            conn.last_updated = new Date().toISOString();
          });
        }
        evse.last_updated = new Date().toISOString();
      });
    }

    if (payload.connectionProfileId && !mongoose.isValidObjectId(payload.connectionProfileId)) {
      payload.connectionProfileId = null;
    } else if (payload.connectionProfileId === "") {
      payload.connectionProfileId = null;
    }

    if (getConnectionStatus() === "CONNECTED") {
      const locFilter = req.user?.isSuperAdmin
        ? { id }
        : { id, ...buildTenantVisibilityFilter(ownerId) };
      const existingLoc = await OcpiLocation.findOne(locFilter).lean();
      if (existingLoc) {
        payload.userId = existingLoc.userId || ownerId;
        if (existingLoc.assignedUserIds && !payload.assignedUserIds) {
          payload.assignedUserIds = existingLoc.assignedUserIds;
        }
        await OcpiLocation.findByIdAndUpdate(existingLoc._id, payload, { new: true, runValidators: true });
      } else {
        await OcpiLocation.findOneAndUpdate({ userId: ownerId, id }, payload, { upsert: true, new: true, runValidators: true });
      }
    }
    memoryLocations.set(id, JSON.parse(JSON.stringify(payload)));

    return res.json({
      success: true,
      message: `Location '${id}' updated successfully.`,
      location: {
        ...toCleanOcpiLocation(payload),
        connectionProfileId: payload.connectionProfileId || null,
      },
    });
  } catch (err) {
    return res.status(500).json({ error: "Failed to update location: " + err.message });
  }
});

// PUT /api/cpo/locations/:id/assign - Super Admin assigns/shares a CPO location with one or multiple users
router.put(["/cpo/locations/:id/assign", "/api/cpo/locations/:id/assign"], async (req, res) => {
  if (!req.user?.isSuperAdmin) {
    return res.status(403).json({ success: false, error: "Forbidden: Only Super Admin can assign CPO locations." });
  }
  const { id } = req.params;
  try {
    const query = mongoose.isValidObjectId(id) ? { $or: [{ _id: id }, { id }] } : { id };
    const doc = await OcpiLocation.findOne(query);
    if (!doc) return res.status(404).json({ success: false, error: `Location '${id}' not found.` });

    if (Array.isArray(req.body?.assignedUserIds)) {
      const cleanIds = [...new Set(req.body.assignedUserIds.map(String).filter((uid) => mongoose.isValidObjectId(uid)))];
      doc.assignedUserIds = cleanIds;
      await doc.save();
      return res.json({
        success: true,
        message: cleanIds.length
          ? `Location '${doc.id}' shared with ${cleanIds.length} user(s).`
          : `Cleared shared user assignments on location '${doc.id}'.`,
        locationId: doc.id,
        assignedUserIds: cleanIds,
      });
    }

    const targetUserId = String(req.body?.userId || "").trim();
    if (!targetUserId || (targetUserId !== "SUPER_ADMIN" && !mongoose.isValidObjectId(targetUserId))) {
      return res.status(400).json({ success: false, error: "Valid assignedUserIds array or userId is required." });
    }
    let targetLabel = "Super Admin";
    if (targetUserId !== "SUPER_ADMIN") {
      const targetUser = await User.findById(targetUserId).lean();
      if (!targetUser) return res.status(404).json({ success: false, error: "Target user not found." });
      targetLabel = targetUser.displayName || targetUser.username;
    }

    doc.userId = targetUserId;
    await doc.save();

    return res.json({
      success: true,
      message: `Location '${doc.id}' assigned to ${targetLabel}.`,
      locationId: doc.id,
      userId: targetUserId,
    });
  } catch (err) {
    return res.status(500).json({ success: false, error: "Failed to assign location: " + err.message });
  }
});

// DELETE /api/cpo/locations/:id
router.delete(["/cpo/locations/:id", "/api/cpo/locations/:id", "/cpo/locations", "/api/cpo/locations"], async (req, res) => {
  try {
    const actionCheck = await consumeUserAction(req, "canDeleteLocation", "delete CPO locations");
    if (!actionCheck.allowed) {
      return res.status(actionCheck.status || 403).json({ error: actionCheck.error });
    }
    const ownerId = getReqUserId(req);
    const id = req.params.id || req.query.id || req.body?.id;
    if (!id) {
      return res.status(400).json({ error: "Location ID is required." });
    }
    if (getConnectionStatus() === "CONNECTED") {
      const delBase = req.user?.isSuperAdmin ? {} : { userId: ownerId };
      await OcpiLocation.deleteOne({ ...delBase, id });
      if (/^[0-9a-fA-F]{24}$/.test(id)) {
        await OcpiLocation.deleteOne({ ...delBase, _id: id });
      }
    }
    memoryLocations.delete(id);

    return res.json({ success: true, message: `Location '${id}' deleted successfully.` });
  } catch (err) {
    return res.status(500).json({ error: "Failed to delete location: " + err.message });
  }
});

// POST /api/cpo/locations/push - Push Location(s) directly to connected partner eMSP Receiver endpoint
router.post(["/cpo/locations/push", "/api/cpo/locations/push"], async (req, res) => {
  try {
    const actionCheck = await consumeUserAction(req, "canPushLocations", "push CPO locations to eMSP");
    if (!actionCheck.allowed) {
      return res.status(actionCheck.status || 403).json({ success: false, error: actionCheck.error });
    }
    const ownerId = getReqUserId(req);
    const { profileId, locationId } = req.body || {};
    const targetPid = profileId || req.query?.profileId || null;
    if (targetPid) {
      const owned = await assertProfileOwned(req, targetPid);
      if (!owned) return res.status(403).json({ success: false, error: "Forbidden: Connection profile not owned by you." });
    }
    const result = await pushLocationsToEmsp({
      userId: ownerId,
      isSuperAdmin: Boolean(req.user?.isSuperAdmin),
      profileId: targetPid,
      locationId: locationId || req.query?.locationId || null,
    });
    return res.json(result);
  } catch (err) {
    const status = err.response?.status || (err.message.includes("No CPO") ? 400 : 502);
    return res.status(status).json({
      success: false,
      error: err.message,
      httpStatus: err.response?.status ?? null,
    });
  }
});

// POST /api/cpo/locations/:id/push - Push single location directly to connected partner eMSP Receiver endpoint
router.post(["/cpo/locations/:id/push", "/api/cpo/locations/:id/push"], async (req, res) => {
  try {
    const actionCheck = await consumeUserAction(req, "canPushLocations", "push CPO locations to eMSP");
    if (!actionCheck.allowed) {
      return res.status(actionCheck.status || 403).json({ success: false, error: actionCheck.error });
    }
    const ownerId = getReqUserId(req);
    const { id } = req.params;
    const { profileId } = req.body || {};
    const targetPid = profileId || req.query?.profileId || null;
    if (targetPid) {
      const owned = await assertProfileOwned(req, targetPid);
      if (!owned) return res.status(403).json({ success: false, error: "Forbidden: Connection profile not owned by you." });
    }
    const result = await pushLocationsToEmsp({
      userId: ownerId,
      isSuperAdmin: Boolean(req.user?.isSuperAdmin),
      profileId: targetPid,
      locationId: id,
    });
    return res.json(result);
  } catch (err) {
    const status = err.response?.status || (err.message.includes("No CPO") ? 400 : 502);
    return res.status(status).json({
      success: false,
      error: err.message,
      httpStatus: err.response?.status ?? null,
    });
  }
});

// POST /api/cpo/locations/:locationId/evses/:evseUid/status
// or POST /api/cpo/evse/status (EVSE Status Simulator: BLOCKED / Preparing / Available)
router.post(
  [
    "/cpo/locations/:locationId/evses/:evseUid/status",
    "/api/cpo/locations/:locationId/evses/:evseUid/status",
    "/api/cpo/evse/status",
    "/cpo/evse/status",
  ],
  async (req, res) => {
    try {
      const locationId = req.params.locationId || req.body?.location_id || req.body?.locationId;
      const evseUid = req.params.evseUid || req.body?.evse_uid || req.body?.evseUid;
      const status = req.body?.status || "BLOCKED";
      const trigger = req.body?.trigger || (status === "BLOCKED" ? "MANUAL_PREPARING_GUN_CONNECTED" : "MANUAL_STATUS_CHANGE");
      const profileId = req.body?.profileId || req.query?.profileId || null;

      if (!locationId) {
        return res.status(400).json({ success: false, error: "location_id is required." });
      }

      const outcome = await setEvseStatus({ locationId, evseUid, status, trigger, profileId });
      if (!outcome.success) {
        return res.status(404).json(outcome);
      }

      return res.json({
        success: true,
        message: `EVSE '${outcome.evse_uid}' status set to ${status} (${trigger})`,
        ...outcome,
      });
    } catch (err) {
      return res.status(500).json({ success: false, error: err.message });
    }
  }
);

// GET /api/cpo/tariffs
router.get("/cpo/tariffs", async (req, res) => {
  try {
    const ownerId = getReqUserId(req);
    let tariffs = [];
    if (getConnectionStatus() === "CONNECTED") {
      let tariffFilter = {};
      if (!req.user?.isSuperAdmin) {
        const accessibleProfiles = await OcpiConnectionProfile.find(buildTenantVisibilityFilter(ownerId)).select("userId").lean();
        const tariffOwners = [...new Set([ownerId, ...accessibleProfiles.map((p) => String(p.userId || "SUPER_ADMIN"))])];
        tariffFilter = { userId: { $in: tariffOwners } };
      }
      const docs = await OcpiTariff.find(tariffFilter).sort({ last_updated: -1 }).lean();
      tariffs = docs.map((t) => ({
        ...toCleanOcpiTariff(t),
        price_summary: t.price_summary || formatPriceSummary(t),
      }));
    } else {
      tariffs = Array.from(memoryTariffs.values()).map((t) => ({
        ...toCleanOcpiTariff(t),
        price_summary: t.price_summary || formatPriceSummary(t),
      }));
    }
    return res.json({ success: true, count: tariffs.length, tariffs });
  } catch (err) {
    return res.status(500).json({ error: "Failed to list tariffs: " + err.message });
  }
});

// POST /api/cpo/tariffs
router.post("/cpo/tariffs", async (req, res) => {
  try {
    const ownerId = getReqUserId(req);
    const payload = req.body || {};
    payload.userId = ownerId;
    if (!payload.id || !payload.id.trim()) {
      payload.id = `TAR-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
    } else {
      payload.id = payload.id.trim();
    }

    payload.country_code = (payload.country_code || simulator.countryCode).toUpperCase();
    payload.party_id = (payload.party_id || simulator.partyId).toUpperCase();
    payload.currency = (payload.currency || "INR").toUpperCase();
    payload.last_updated = new Date().toISOString();
    payload.price_summary = formatPriceSummary(payload);

    if (getConnectionStatus() === "CONNECTED") {
      await OcpiTariff.findOneAndUpdate({ userId: ownerId, id: payload.id }, payload, {
        upsert: true,
        new: true,
        runValidators: true,
      });
    }
    memoryTariffs.set(payload.id, JSON.parse(JSON.stringify(payload)));

    return res.json({
      success: true,
      message: `Tariff '${payload.id}' saved successfully.`,
      tariff: toCleanOcpiTariff(payload),
      price_summary: payload.price_summary,
    });
  } catch (err) {
    return res.status(500).json({ error: "Failed to save tariff: " + err.message });
  }
});

async function enrichWithHandshakeAttribution(items, ownerId, isSuperAdmin) {
  if (!Array.isArray(items) || !items.length || getConnectionStatus() !== "CONNECTED") return items;
  const profileQuery = isSuperAdmin ? { simulatorRole: "CPO" } : { simulatorRole: "CPO", ...buildTenantVisibilityFilter(ownerId) };
  const profiles = await OcpiConnectionProfile.find(profileQuery).lean();
  const byId = new Map();
  const byParty = new Map();
  for (const p of profiles) {
    byId.set(String(p._id), p);
    for (const r of p.partnerRoles || []) {
      if (r.country_code && r.party_id) {
        const key = `${String(r.country_code).toUpperCase()}/${String(r.party_id).toUpperCase()}`;
        if (!byParty.has(key)) byParty.set(key, p);
      }
    }
  }
  return items.map((item) => {
    let prof = item.connectionProfileId ? byId.get(String(item.connectionProfileId)) : null;
    const tokCc = item.cdr_token?.country_code ? String(item.cdr_token.country_code).toUpperCase() : null;
    const tokPid = item.cdr_token?.party_id ? String(item.cdr_token.party_id).toUpperCase() : null;
    if (!prof && tokCc && tokPid) {
      prof = byParty.get(`${tokCc}/${tokPid}`) || null;
    }
    const partnerRole = prof
      ? ((prof.partnerRoles || []).find((r) => r.role === "EMSP") || (prof.partnerRoles || [])[0] || null)
      : null;
    const emspParty = partnerRole
      ? `${partnerRole.country_code} / ${partnerRole.party_id}`
      : (tokCc && tokPid ? `${tokCc} / ${tokPid}` : null);
    return {
      ...item,
      handshakeName: prof ? prof.name : null,
      emspPartnerName: partnerRole?.business_details?.name || null,
      emspParty,
    };
  });
}

async function buildCpoProfileSessionFilter(profileId) {
  if (!profileId || !mongoose.isValidObjectId(profileId)) return null;
  const prof = await OcpiConnectionProfile.findById(profileId).lean();
  if (!prof) return { connectionProfileId: profileId };

  const orClauses = [{ connectionProfileId: prof._id }];
  // Also match legacy sessions/CDRs (without connectionProfileId) via partner's cdr_token country_code/party_id
  const partnerClauses = [];
  for (const r of prof.partnerRoles || []) {
    if (r.country_code && r.party_id) {
      partnerClauses.push({
        "cdr_token.country_code": String(r.country_code).toUpperCase(),
        "cdr_token.party_id": String(r.party_id).toUpperCase(),
      });
    }
  }
  if (partnerClauses.length) {
    orClauses.push({
      $and: [
        { $or: [{ connectionProfileId: null }, { connectionProfileId: { $exists: false } }] },
        { $or: partnerClauses },
      ],
    });
  }
  // Also match by simulator's own country_code + party_id for legacy sessions without connectionProfileId
  if (prof.simulatorCountryCode && prof.simulatorPartyId) {
    orClauses.push({
      $and: [
        { $or: [{ connectionProfileId: null }, { connectionProfileId: { $exists: false } }] },
        { country_code: String(prof.simulatorCountryCode).toUpperCase(), party_id: String(prof.simulatorPartyId).toUpperCase() },
      ],
    });
  }
  return { $or: orClauses };
}

// GET /api/cpo/sessions
router.get("/cpo/sessions", async (req, res) => {
  const ownerId = getReqUserId(req);
  let sessions = [];
  if (getConnectionStatus() === "CONNECTED") {
    const clauses = [];
    if (!req.user?.isSuperAdmin) {
      const accessibleProfiles = await OcpiConnectionProfile.find(buildTenantVisibilityFilter(ownerId)).select("_id").lean();
      const accessibleProfileIds = accessibleProfiles.map((p) => p._id);
      clauses.push({
        $or: [
          { userId: ownerId },
          ...(accessibleProfileIds.length ? [{ connectionProfileId: { $in: accessibleProfileIds } }] : []),
        ],
      });
    }
    if (req.query.profileId && req.query.profileId !== "ALL" && mongoose.isValidObjectId(req.query.profileId)) {
      const profFilter = await buildCpoProfileSessionFilter(req.query.profileId);
      if (profFilter) clauses.push(profFilter);
    }
    const filter = clauses.length > 1 ? { $and: clauses } : (clauses[0] || {});
    sessions = await OcpiSession.find(filter).sort({ last_updated: -1 }).lean();
    sessions = await enrichWithHandshakeAttribution(sessions, ownerId, Boolean(req.user?.isSuperAdmin));
  } else {
    sessions = Array.from(memorySessions.values());
  }
  return res.json({ success: true, count: sessions.length, sessions });
});

// POST /api/cpo/sessions/:id/close - Mark an active CPO session as COMPLETED (and stop active simulation if matching)
router.post("/cpo/sessions/:id/close", async (req, res) => {
  const ownerId = getReqUserId(req);
  const { id } = req.params;
  const now = new Date().toISOString();
  try {
    // If this session is currently running in the live simulator, stop it cleanly first
    const simState = getActiveSimulationState();
    if (simState && simState.sessionId === id && simState.status === "ACTIVE") {
      try {
        await handleStopSessionCommand({ session_id: id });
      } catch (_) { }
    }

    if (getConnectionStatus() === "CONNECTED") {
      const filter = req.user?.isSuperAdmin ? { id } : { userId: ownerId, id };
      const doc = await OcpiSession.findOneAndUpdate(
        filter,
        { $set: { status: "COMPLETED", end_date_time: now, last_updated: now } },
        { new: true }
      );
      if (!doc) {
        return res.status(404).json({ success: false, error: `Session '${id}' not found.` });
      }
      if (doc.location_id && doc.evse_uid) {
        await OcpiLocation.updateOne(
          { id: doc.location_id, "evses.uid": doc.evse_uid },
          { $set: { "evses.$.status": "AVAILABLE", last_updated: now } }
        ).catch(() => { });
      }
    }
    const mem = memorySessions.get(id);
    if (mem) {
      mem.status = "COMPLETED";
      mem.end_date_time = now;
      mem.last_updated = now;
      memorySessions.set(id, mem);
    }

    return res.json({ success: true, message: `Session '${id}' marked as COMPLETED.` });
  } catch (err) {
    return res.status(500).json({ success: false, error: "Failed to close session: " + err.message });
  }
});

// POST /api/cpo/sessions (create/simulate session)
router.post("/cpo/sessions", async (req, res) => {
  const ownerId = getReqUserId(req);
  const payload = req.body || {};
  payload.userId = ownerId;
  payload.id = payload.id || `SES-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
  payload.country_code = (payload.country_code || simulator.countryCode).toUpperCase();
  payload.party_id = (payload.party_id || simulator.partyId).toUpperCase();
  payload.start_date_time = payload.start_date_time || new Date().toISOString();
  payload.last_updated = new Date().toISOString();

  if (getConnectionStatus() === "CONNECTED") {
    await OcpiSession.findOneAndUpdate({ userId: ownerId, id: payload.id }, payload, { upsert: true, new: true });
  }
  memorySessions.set(payload.id, payload);

  return res.json({ success: true, session: payload });
});

// GET /api/cpo/cdrs
router.get("/cpo/cdrs", async (req, res) => {
  const ownerId = getReqUserId(req);
  let cdrs = [];
  if (getConnectionStatus() === "CONNECTED") {
    const clauses = [];
    if (!req.user?.isSuperAdmin) {
      const accessibleProfiles = await OcpiConnectionProfile.find(buildTenantVisibilityFilter(ownerId)).select("_id").lean();
      const accessibleProfileIds = accessibleProfiles.map((p) => p._id);
      clauses.push({
        $or: [
          { userId: ownerId },
          ...(accessibleProfileIds.length ? [{ connectionProfileId: { $in: accessibleProfileIds } }] : []),
        ],
      });
    }
    if (req.query.profileId && req.query.profileId !== "ALL" && mongoose.isValidObjectId(req.query.profileId)) {
      const profFilter = await buildCpoProfileSessionFilter(req.query.profileId);
      if (profFilter) clauses.push(profFilter);
    }
    const filter = clauses.length > 1 ? { $and: clauses } : (clauses[0] || {});
    cdrs = await OcpiCdr.find(filter).sort({ last_updated: -1 }).lean();
    cdrs = await enrichWithHandshakeAttribution(cdrs, ownerId, Boolean(req.user?.isSuperAdmin));
  } else {
    cdrs = Array.from(memoryCdrs.values());
  }
  return res.json({ success: true, count: cdrs.length, cdrs });
});

// POST /api/cpo/cdrs (create CDR)
router.post("/cpo/cdrs", async (req, res) => {
  const ownerId = getReqUserId(req);
  const payload = req.body || {};
  payload.userId = ownerId;
  payload.id = payload.id || `CDR-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
  payload.country_code = (payload.country_code || simulator.countryCode).toUpperCase();
  payload.party_id = (payload.party_id || simulator.partyId).toUpperCase();
  payload.start_date_time = payload.start_date_time || new Date(Date.now() - 3600000).toISOString();
  payload.stop_date_time = payload.stop_date_time || new Date().toISOString();
  payload.last_updated = new Date().toISOString();

  if (getConnectionStatus() === "CONNECTED") {
    await OcpiCdr.findOneAndUpdate({ userId: ownerId, id: payload.id }, payload, { upsert: true, new: true });
  }
  memoryCdrs.set(payload.id, payload);

  return res.json({ success: true, cdr: payload });
});

// GET /api/cpo/tokens
router.get("/cpo/tokens", async (req, res) => {
  const ownerId = getReqUserId(req);
  let tokens = [];
  if (getConnectionStatus() === "CONNECTED") {
    const tokenFilter = req.user?.isSuperAdmin ? {} : { userId: ownerId };
    tokens = await OcpiToken.find(tokenFilter).sort({ last_updated: -1 }).lean();
  } else {
    tokens = Array.from(memoryTokens.values());
  }
  return res.json({ success: true, count: tokens.length, tokens });
});

// POST /api/cpo/tokens
router.post("/cpo/tokens", async (req, res) => {
  const ownerId = getReqUserId(req);
  const payload = req.body || {};
  payload.userId = ownerId;
  payload.uid = payload.uid || `TOK-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
  payload.country_code = (payload.country_code || simulator.countryCode).toUpperCase();
  payload.party_id = (payload.party_id || simulator.partyId).toUpperCase();
  payload.last_updated = new Date().toISOString();

  if (getConnectionStatus() === "CONNECTED") {
    await OcpiToken.findOneAndUpdate({ userId: ownerId, uid: payload.uid }, payload, { upsert: true, new: true });
  }
  memoryTokens.set(payload.uid, payload);

  return res.json({ success: true, token: payload });
});

/* -------------------------------------------------------------------------- */
/* LOGS & MONITORING                                                          */
/* -------------------------------------------------------------------------- */

// GET /api/logs
router.get("/logs", async (req, res) => {
  const filter = String(req.query.filter || req.query.type || "ALL").toUpperCase();
  const moduleFilter = req.query.module ? String(req.query.module).toLowerCase() : null;
  const roleFilter = req.query.role && String(req.query.role).toUpperCase() !== "ALL"
    ? String(req.query.role).toUpperCase()
    : null;
  const profileIdFilter = req.query.profileId && String(req.query.profileId).trim() !== "ALL"
    ? String(req.query.profileId).trim()
    : null;
  const directionFilter = req.query.direction && String(req.query.direction).toUpperCase() !== "ALL"
    ? String(req.query.direction).toUpperCase()
    : null;
  const methodFilter = req.query.method && String(req.query.method).toUpperCase() !== "ALL"
    ? String(req.query.method).toUpperCase()
    : null;
  const statusFilter = req.query.status !== undefined && req.query.status !== ""
    ? Number(req.query.status)
    : null;
  const searchQuery = req.query.search ? String(req.query.search).trim() : null;
  const startDate = req.query.startDate || req.query.date_from ? new Date(req.query.startDate || req.query.date_from) : null;
  const endDate = req.query.endDate || req.query.date_to ? new Date(req.query.endDate || req.query.date_to) : null;
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const limit = Math.min(200, Math.max(1, parseInt(req.query.limit, 10) || 50));

  const escapeRegex = (str) => str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

  try {
    if (getConnectionStatus() === "CONNECTED") {
      const tenantConditions = [];
      if (!req.user?.isSuperAdmin) {
        const ownerId = getReqUserId(req);
        const ownedProfiles = await OcpiConnectionProfile.find(buildTenantVisibilityFilter(ownerId))
          .select("_id remoteVersionsUrl remoteCredentialsUrl userId")
          .lean();
        await backfillUnlinkedHandshakeLogs(ownedProfiles);
        const ownedProfileIds = ownedProfiles.map((p) => p._id);
        tenantConditions.push({
          $or: [
            { userId: ownerId },
            ...(ownedProfileIds.length ? [{ profileId: { $in: ownedProfileIds } }] : []),
          ],
        });
      } else if (req.query.userId && String(req.query.userId).trim() !== "ALL") {
        const filterUid = String(req.query.userId).trim();
        const userProfiles = await OcpiConnectionProfile.find(buildTenantVisibilityFilter(filterUid))
          .select("_id remoteVersionsUrl remoteCredentialsUrl userId")
          .lean();
        await backfillUnlinkedHandshakeLogs(userProfiles);
        const userProfileIds = userProfiles.map((p) => p._id);
        tenantConditions.push({
          $or: [
            { userId: filterUid },
            ...(userProfileIds.length ? [{ profileId: { $in: userProfileIds } }] : []),
          ],
        });
      }

      const andConditions = [...tenantConditions];
      const statsBaseConditions = [...tenantConditions];

      if (profileIdFilter) {
        if (profileIdFilter === "UNLINKED") {
          andConditions.push({ profileId: null });
          statsBaseConditions.push({ profileId: null });
        } else if (mongoose.Types.ObjectId.isValid(profileIdFilter)) {
          if (req.user?.isSuperAdmin && (!req.query.userId || String(req.query.userId).trim() === "ALL")) {
            const singleProf = await OcpiConnectionProfile.findById(profileIdFilter)
              .select("_id remoteVersionsUrl remoteCredentialsUrl userId")
              .lean();
            if (singleProf) await backfillUnlinkedHandshakeLogs([singleProf]);
          }
          const pidObj = new mongoose.Types.ObjectId(profileIdFilter);
          andConditions.push({ profileId: pidObj });
          statsBaseConditions.push({ profileId: pidObj });
        }
      }

      if (filter === "REQUEST") {
        andConditions.push({ $or: [{ type: "REQUEST" }, { type: "TRANSACTION" }] });
      } else if (filter === "RESPONSE") {
        andConditions.push({ $or: [{ type: "RESPONSE" }, { type: "TRANSACTION", response: { $ne: null } }] });
      } else if (filter === "ERROR") {
        andConditions.push({
          $or: [
            { type: "ERROR" },
            { "error.message": { $ne: null } },
            { transportErrorMessage: { $ne: null } },
            { transportErrorCode: { $ne: null } },
          ],
        });
      } else if (filter === "SUCCESS") {
        andConditions.push({
          $or: [
            { httpStatus: { $gte: 200, $lt: 300 } },
            { "response.httpStatus": { $gte: 200, $lt: 300 } },
          ],
        });
        andConditions.push({
          $and: [
            { $or: [{ ocpiStatusCode: null }, { ocpiStatusCode: 1000 }] },
            { $or: [{ "response.ocpiStatusCode": null }, { "response.ocpiStatusCode": 1000 }] },
            { "error.message": null },
            { transportErrorMessage: null },
            { transportErrorCode: null },
          ],
        });
      } else if (filter === "HTTP_ERROR") {
        andConditions.push({
          $or: [
            { httpStatus: { $gte: 400 } },
            { ocpiStatusCode: { $exists: true, $nin: [null, 1000] } },
            { "response.httpStatus": { $gte: 400 } },
            { "response.ocpiStatusCode": { $exists: true, $nin: [null, 1000] } },
          ],
        });
      } else if (filter === "TRANSPORT_ERROR") {
        andConditions.push({
          $or: [
            { type: "ERROR" },
            { transportErrorCode: { $ne: null } },
            { transportErrorMessage: { $ne: null } },
            { "error.code": { $ne: null } },
            { "error.message": { $ne: null }, response: null },
            { response: null, type: "TRANSACTION" },
          ],
        });
      } else if (filter === "INBOUND") {
        andConditions.push({ direction: "INBOUND" });
      } else if (filter === "OUTBOUND") {
        andConditions.push({ direction: "OUTBOUND" });
      }

      if (moduleFilter) andConditions.push({ module: moduleFilter });
      if (roleFilter) andConditions.push({ simulatorRole: roleFilter });
      if (directionFilter && !["INBOUND", "OUTBOUND"].includes(filter)) {
        andConditions.push({ direction: directionFilter });
      }
      if (methodFilter) {
        andConditions.push({
          $or: [
            { method: methodFilter },
            { "request.method": methodFilter },
          ],
        });
      }
      if (statusFilter !== null && !isNaN(statusFilter)) {
        andConditions.push({
          $or: [{ httpStatus: statusFilter }, { "response.httpStatus": statusFilter }],
        });
      }

      if (startDate || endDate) {
        const tsCond = {};
        if (startDate && !isNaN(startDate.getTime())) tsCond.$gte = startDate;
        if (endDate && !isNaN(endDate.getTime())) tsCond.$lte = endDate;
        if (Object.keys(tsCond).length) andConditions.push({ timestamp: tsCond });
      }

      if (searchQuery) {
        const safeRegex = escapeRegex(searchQuery);
        const searchOr = [
          { url: { $regex: safeRegex, $options: "i" } },
          { "request.url": { $regex: safeRegex, $options: "i" } },
          { method: { $regex: safeRegex, $options: "i" } },
          { "request.method": { $regex: safeRegex, $options: "i" } },
          { module: { $regex: safeRegex, $options: "i" } },
          { requestId: { $regex: safeRegex, $options: "i" } },
          { correlationId: { $regex: safeRegex, $options: "i" } },
          { transportErrorMessage: { $regex: safeRegex, $options: "i" } },
          { transportErrorCode: { $regex: safeRegex, $options: "i" } },
          { "error.message": { $regex: safeRegex, $options: "i" } },
          { "error.code": { $regex: safeRegex, $options: "i" } },
          { ocpiStatusMessage: { $regex: safeRegex, $options: "i" } },
          { "response.ocpiStatusMessage": { $regex: safeRegex, $options: "i" } },
        ];
        if (/^\d+$/.test(searchQuery)) {
          const numVal = Number(searchQuery);
          searchOr.push(
            { httpStatus: numVal },
            { "response.httpStatus": numVal },
            { ocpiStatusCode: numVal },
            { "response.ocpiStatusCode": numVal }
          );
        }
        andConditions.push({ $or: searchOr });
      }

      const query = andConditions.length ? { $and: andConditions } : {};
      const withTenant = (cond) => (statsBaseConditions.length ? { $and: [...statsBaseConditions, cond] } : cond);

      const [
        totalDocuments,
        totalTransactions,
        legacyRequests,
        legacyResponses,
        totalErrors,
        docs,
      ] = await Promise.all([
        OcpiApiLog.countDocuments(query),
        OcpiApiLog.countDocuments(withTenant({ type: "TRANSACTION" })),
        OcpiApiLog.countDocuments(withTenant({ type: "REQUEST" })),
        OcpiApiLog.countDocuments(withTenant({ type: "RESPONSE" })),
        OcpiApiLog.countDocuments(
          withTenant({
            $or: [
              { type: "ERROR" },
              { "error.message": { $ne: null } },
              { transportErrorMessage: { $ne: null } },
              { transportErrorCode: { $ne: null } },
              { httpStatus: { $gte: 400 } },
              { "response.httpStatus": { $gte: 400 } },
              { "response.ocpiStatusCode": { $exists: true, $nin: [null, 1000] } },
            ],
          })
        ),
        OcpiApiLog.find(query)
          .sort({ timestamp: -1 })
          .skip((page - 1) * limit)
          .limit(limit)
          .lean(),
      ]);

      const totalRequests = totalTransactions + legacyRequests;
      const totalResponses = totalTransactions + legacyResponses;

      function formatLogDoc(doc) {
        const reqObj = doc.request || {
          method: doc.method,
          url: doc.url,
          headers: doc.requestHeaders || {},
          body: doc.requestBody ?? null,
        };
        let resObj =
          doc.response !== undefined
            ? doc.response
            : doc.httpStatus != null || doc.responseBody != null
              ? {
                httpStatus: doc.httpStatus,
                headers: doc.responseHeaders || {},
                body: doc.responseBody ?? null,
                ocpiStatusCode: doc.ocpiStatusCode,
                ocpiStatusMessage: doc.ocpiStatusMessage,
              }
              : null;

        if (
          resObj &&
          resObj.body &&
          typeof resObj.body === "object" &&
          resObj.body.status_message === "[REDACTED]"
        ) {
          const actualMsg = doc.ocpiStatusMessage || resObj.ocpiStatusMessage;
          if (actualMsg && actualMsg !== "[REDACTED]") {
            resObj = {
              ...resObj,
              body: { ...resObj.body, status_message: actualMsg },
            };
          }
        }
        const errObj =
          doc.error ||
          (doc.transportErrorMessage || doc.transportErrorCode
            ? {
              code: doc.transportErrorCode,
              message: doc.transportErrorMessage,
            }
            : null);

        return {
          id: doc._id ? doc._id.toString() : doc.id,
          time: doc.timestamp
            ? doc.timestamp.toISOString
              ? doc.timestamp.toISOString()
              : doc.timestamp
            : new Date().toISOString(),
          type: doc.type || "TRANSACTION",
          direction: doc.direction,
          method: reqObj.method || doc.method,
          url: reqObj.url || doc.url,
          httpStatus: resObj ? resObj.httpStatus : doc.httpStatus ?? null,
          ocpiStatus: resObj ? resObj.ocpiStatusCode ?? resObj.ocpiStatus : doc.ocpiStatusCode ?? null,
          ocpiStatusMessage: resObj ? resObj.ocpiStatusMessage ?? null : doc.ocpiStatusMessage ?? null,
          durationMs: doc.durationMs,
          requestId: doc.requestId,
          correlationId: doc.correlationId,
          module: doc.module,
          request: reqObj,
          response: resObj,
          error: errObj,
          headers: reqObj.headers || doc.requestHeaders || {},
          body: reqObj.body !== undefined ? reqObj.body : doc.requestBody ?? null,
          responseHeaders: resObj ? resObj.headers || {} : doc.responseHeaders || {},
          responseBody: resObj ? resObj.body ?? null : doc.responseBody ?? null,
          transportErrorCode: errObj ? errObj.code : doc.transportErrorCode,
          transportErrorMessage: errObj ? errObj.message : doc.transportErrorMessage,
          simulatorRole: doc.simulatorRole,
          profileId: doc.profileId ? doc.profileId.toString() : null,
        };
      }

      const logs = docs.map(formatLogDoc);

      return res.json({
        totalRequests,
        totalResponses,
        totalErrors,
        retainedEvents: totalDocuments,
        filteredTotal: totalDocuments,
        page,
        limit,
        totalPages: Math.max(1, Math.ceil(totalDocuments / limit)),
        source: "MONGODB",
        logs,
      });
    }

    // In-memory fallback
    const memoryLogs = getMemoryLogs();
    const filtered = memoryLogs.filter((entry) => {
      const isTx = entry.type === "TRANSACTION" || Boolean(entry.request);
      const http = entry.response ? entry.response.httpStatus : entry.httpStatus;
      const ocpi = entry.response ? (entry.response.ocpiStatusCode ?? entry.response.ocpiStatus) : (entry.ocpiStatusCode ?? entry.ocpiStatus);
      const err = entry.error || entry.transportErrorMessage || entry.transportErrorCode;
      const entryMethod = String(entry.request?.method || entry.method || "").toUpperCase();
      const entryTime = entry.time ? new Date(entry.time) : null;

      if (filter === "REQUEST" && !isTx && entry.type !== "REQUEST") return false;
      if (filter === "RESPONSE" && !isTx && entry.type !== "RESPONSE") return false;
      if (filter === "ERROR" && !err && entry.type !== "ERROR") return false;
      if (filter === "INBOUND" && entry.direction !== "INBOUND") return false;
      if (filter === "OUTBOUND" && entry.direction !== "OUTBOUND") return false;
      if (filter === "SUCCESS") {
        if (http == null || http < 200 || http >= 300) return false;
        if (ocpi != null && ocpi !== 1000) return false;
        if (err) return false;
      }
      if (filter === "HTTP_ERROR" && !((http != null && http >= 400) || (ocpi != null && ocpi !== 1000))) return false;
      if (filter === "TRANSPORT_ERROR" && !(entry.type === "ERROR" || Boolean(err) || (isTx && entry.response === null))) return false;
      if (directionFilter && entry.direction !== directionFilter) return false;
      if (methodFilter && entryMethod !== methodFilter) return false;
      if (moduleFilter && entry.module !== moduleFilter) return false;
      if (roleFilter && entry.simulatorRole !== roleFilter) return false;
      if (profileIdFilter) {
        const entryPid = entry.profileId ? String(entry.profileId) : null;
        if (profileIdFilter === "UNLINKED" && entryPid !== null) return false;
        if (profileIdFilter !== "UNLINKED" && entryPid !== profileIdFilter) return false;
      }
      if (statusFilter !== null && !isNaN(statusFilter) && http !== statusFilter) return false;
      if (startDate && !isNaN(startDate.getTime()) && entryTime && entryTime < startDate) return false;
      if (endDate && !isNaN(endDate.getTime()) && entryTime && entryTime > endDate) return false;
      if (searchQuery) {
        const str = JSON.stringify(entry).toLowerCase();
        if (!str.includes(searchQuery.toLowerCase())) return false;
      }
      return true;
    });

    return res.json({
      totalRequests: memoryLogs.filter((e) => e.type === "TRANSACTION" || e.type === "REQUEST").length,
      totalResponses: memoryLogs.filter((e) => (e.type === "TRANSACTION" && e.response !== null) || e.type === "RESPONSE").length,
      totalErrors: memoryLogs.filter(
        (e) =>
          e.type === "ERROR" ||
          (e.error && e.error.message) ||
          (e.response && e.response.httpStatus >= 400) ||
          e.httpStatus >= 400
      ).length,
      retainedEvents: filtered.length,
      filteredTotal: filtered.length,
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(filtered.length / limit)),
      source: "MEMORY",
      logs: filtered.slice().reverse().slice((page - 1) * limit, page * limit),
    });
  } catch (err) {
    return res.status(500).json({ error: "Failed to retrieve logs: " + err.message });
  }
});

// GET /api/logs/:id
router.get("/logs/:id", async (req, res) => {
  const { id } = req.params;
  if (!id) return res.status(400).json({ error: "Log ID is required." });

  try {
    if (getConnectionStatus() === "CONNECTED" && mongoose.Types.ObjectId.isValid(id)) {
      const doc = await OcpiApiLog.findById(id).lean();
      if (doc) {
        const reqObj = doc.request || {
          method: doc.method,
          url: doc.url,
          headers: doc.requestHeaders || {},
          body: doc.requestBody ?? null,
        };
        let resObj =
          doc.response !== undefined
            ? doc.response
            : doc.httpStatus != null || doc.responseBody != null
              ? {
                httpStatus: doc.httpStatus,
                headers: doc.responseHeaders || {},
                body: doc.responseBody ?? null,
                ocpiStatusCode: doc.ocpiStatusCode,
                ocpiStatusMessage: doc.ocpiStatusMessage,
              }
              : null;

        if (
          resObj &&
          resObj.body &&
          typeof resObj.body === "object" &&
          resObj.body.status_message === "[REDACTED]"
        ) {
          const actualMsg = doc.ocpiStatusMessage || resObj.ocpiStatusMessage;
          if (actualMsg && actualMsg !== "[REDACTED]") {
            resObj = {
              ...resObj,
              body: { ...resObj.body, status_message: actualMsg },
            };
          }
        }
        const errObj =
          doc.error ||
          (doc.transportErrorMessage || doc.transportErrorCode
            ? {
              code: doc.transportErrorCode,
              message: doc.transportErrorMessage,
            }
            : null);

        return res.json({
          id: doc._id.toString(),
          time: doc.timestamp ? doc.timestamp.toISOString() : new Date().toISOString(),
          type: doc.type || "TRANSACTION",
          direction: doc.direction,
          method: reqObj.method || doc.method,
          url: reqObj.url || doc.url,
          httpStatus: resObj ? resObj.httpStatus : doc.httpStatus ?? null,
          ocpiStatus: resObj ? resObj.ocpiStatusCode ?? resObj.ocpiStatus : doc.ocpiStatusCode ?? null,
          ocpiStatusMessage: resObj ? resObj.ocpiStatusMessage ?? null : doc.ocpiStatusMessage ?? null,
          durationMs: doc.durationMs,
          requestId: doc.requestId,
          correlationId: doc.correlationId,
          module: doc.module,
          request: reqObj,
          response: resObj,
          error: errObj,
          headers: reqObj.headers || doc.requestHeaders || {},
          body: reqObj.body !== undefined ? reqObj.body : doc.requestBody ?? null,
          responseHeaders: resObj ? resObj.headers || {} : doc.responseHeaders || {},
          responseBody: resObj ? resObj.body ?? null : doc.responseBody ?? null,
          transportErrorCode: errObj ? errObj.code : doc.transportErrorCode,
          transportErrorMessage: errObj ? errObj.message : doc.transportErrorMessage,
          simulatorRole: doc.simulatorRole,
        });
      }
    }

    const memLog = getMemoryLogs().find((l) => l.id === id || l.requestId === id);
    if (memLog) return res.json(memLog);

    return res.status(404).json({ error: "Log record not found." });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

// GET /api/validator/schemas - List all 53 OCPI 2.2.1 JSON schemas + ocpi.error.json
router.get("/validator/schemas", (req, res) => {
  try {
    const names = getLoadedSchemaNames();
    const schemas = names.map((name) => {
      const stripped = name.replace(/^ocpi\.2_2_1\./, "").replace(/^ocpi\./, "").replace(/\.json$/, "");
      const rootKey = stripped.split(".")[0];
      const groupMap = {
        location: "Locations",
        locations: "Locations",
        evse: "Locations (EVSE)",
        connector: "Locations (Connector)",
        tariff: "Tariffs",
        tariffs: "Tariffs",
        session: "Sessions",
        sessions: "Sessions",
        cdr: "CDRs",
        cdrs: "CDRs",
        token: "Tokens",
        tokens: "Tokens",
        commands: "Commands",
        chargingprofiles: "Charging Profiles",
        credentials: "Credentials",
        versions: "Versions",
        version_details: "Versions",
        hubclientinfo: "Hub Client Info",
        hubclientinfos: "Hub Client Info",
        error: "Error Envelope",
      };
      return {
        name,
        group: groupMap[rootKey] || "Other",
        label: stripped.replace(/\./g, " · ").replace(/_/g, " "),
      };
    });
    return res.json({
      success: true,
      count: schemas.length,
      schemas,
    });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// GET /api/validator/schemas/:name - Fetch raw JSON Schema definition for inspection
router.get("/validator/schemas/:name", (req, res) => {
  const name = String(req.params.name || "");
  const schema = getRawSchema(name);
  if (!schema) {
    return res.status(404).json({ success: false, error: `Schema "${name}" not found.` });
  }
  return res.json({ success: true, name, schema });
});

// POST /api/validator/validate - Validate a single JSON payload against a selected OCPI 2.2.1 schema
router.post("/validator/validate", (req, res) => {
  try {
    const { schemaName, payload } = req.body || {};
    if (!schemaName) {
      return res.status(400).json({ success: false, error: "Please select a schema to validate against." });
    }
    const result = validateAgainstSchema(schemaName, payload);
    return res.json({
      success: true,
      ...result,
    });
  } catch (err) {
    return res.status(500).json({ success: false, error: "Validation failed: " + err.message });
  }
});

// POST /api/logs/validate - Read-only OCPI 2.2.1 JSON Schema validation for traffic logs (never blocks live /ocpi/* traffic)
router.post("/logs/validate", (req, res) => {
  try {
    const list = Array.isArray(req.body?.transactions)
      ? req.body.transactions
      : req.body?.transaction
      ? [req.body.transaction]
      : [];

    const capped = list.slice(0, 100);
    const results = {};
    for (const tx of capped) {
      const key = String(tx?.id || tx?.requestId || "");
      if (!key) continue;
      results[key] = validateTransactionWithJsonSchemas(tx);
    }

    return res.json({
      success: true,
      engine: "AJV_2_2_1",
      schemasLoaded: getLoadedSchemaCount(),
      results,
    });
  } catch (err) {
    return res.status(500).json({
      success: false,
      error: "Schema validation error: " + err.message,
    });
  }
});

// DELETE /api/logs
router.delete("/logs", async (req, res) => {
  try {
    if (getConnectionStatus() === "CONNECTED") {
      if (req.user?.isSuperAdmin) {
        clearMemoryLogs();
        if (typeof clearSimulationOperations === "function") clearSimulationOperations();
        await OcpiApiLog.deleteMany({});
      } else {
        const ownerId = getReqUserId(req);
        const ownedProfiles = await OcpiConnectionProfile.find({ userId: ownerId }).select("_id").lean();
        const ownedProfileIds = ownedProfiles.map((p) => p._id);
        await OcpiApiLog.deleteMany({
          $or: [
            { userId: ownerId },
            ...(ownedProfileIds.length ? [{ profileId: { $in: ownedProfileIds } }] : []),
          ],
        });
      }
    } else if (req.user?.isSuperAdmin) {
      clearMemoryLogs();
    }
    return res.json({ message: "Traffic logs cleared." });
  } catch (err) {
    return res.status(500).json({ error: "Failed to clear logs: " + err.message });
  }
});

// DELETE /api/simulation/logs - Clear real-time lifecycle logs
router.delete("/simulation/logs", (req, res) => {
  const updated = clearSimulationOperations();
  return res.json({
    success: true,
    message: "Simulation lifecycle logs cleared.",
    simulation: updated,
  });
});

/* -------------------------------------------------------------------------- */
/* SESSION SIMULATION CONTROLLER (UI API)                                     */
/* -------------------------------------------------------------------------- */

// GET /api/simulation/session
router.get("/simulation/session", (req, res) => {
  return res.json({
    success: true,
    simulation: getActiveSimulationState(),
  });
});

// POST /api/simulation/config
router.post("/simulation/config", (req, res) => {
  const updated = updateSimulationConfig(req.body || {});
  return res.json({
    success: true,
    config: updated,
    simulation: getActiveSimulationState(),
  });
});

// POST /api/simulation/test-auth (Validate outbound token directly against EMSP)
router.post("/simulation/test-auth", async (req, res) => {
  try {
    const { url, token, format } = req.body || {};

    if (token !== undefined || format !== undefined) {
      updateSimulationConfig({
        ...(token !== undefined ? { outboundAuthToken: token } : {}),
        ...(format !== undefined ? { tokenHeaderFormat: format } : {}),
      });
    }

    const testUrl = (url || "").trim() || getDiscoveredEmspSessionsUrl() || getDiscoveredEmspLocationsUrl();
    if (!testUrl) {
      return res.status(400).json({
        success: false,
        error: "No endpoint URL configured. Please enter the EMSP Sessions or Locations URL.",
      });
    }

    const authHeaders = getAuthHeaders();
    const httpHeaders = cleanHeadersForHttp(authHeaders);

    let result;
    try {
      result = await trackedRequest("GET", testUrl, { headers: httpHeaders, timeout: 8000 });
    } catch (reqErr) {
      const resp = reqErr.response;
      const ocpiCode = resp?.data?.status_code;
      const ocpiMsg = resp?.data?.status_message;

      let advice = "";
      if (ocpiCode === 2002 || resp?.status === 401 || resp?.status === 403) {
        advice = authHeaders._token_diagnostic?.format === "BASE64"
          ? "Remote EMSP returned '2002 Authorization failed'. The remote server may require RAW token instead of Base64. Try selecting 'Raw Token' format."
          : "Remote EMSP returned '2002 Authorization failed'. Verify that this token matches the partner's token registered in the AWS instance.";
      } else {
        advice = ocpiMsg || reqErr.message;
      }

      return res.json({
        success: false,
        url: testUrl,
        httpStatus: resp?.status || 500,
        ocpiStatusCode: ocpiCode || null,
        ocpiStatusMessage: ocpiMsg || reqErr.message,
        responseHeaders: resp?.headers || null,
        responseBody: resp?.data || reqErr.message,
        sentHeaders: authHeaders,
        diagnostic: advice,
      });
    }

    const ocpiCode = result.data?.status_code;
    const isSuccess = result.status >= 200 && result.status < 300 && (ocpiCode === 1000 || ocpiCode === undefined);

    return res.json({
      success: isSuccess,
      url: testUrl,
      httpStatus: result.status,
      ocpiStatusCode: ocpiCode,
      ocpiStatusMessage: result.data?.status_message,
      responseHeaders: result.headers,
      responseBody: result.data,
      sentHeaders: authHeaders,
      diagnostic: isSuccess
        ? "Authorization succeeded! The remote partner accepted the token and header format."
        : `Remote server responded with OCPI status code ${ocpiCode}: ${result.data?.status_message}`,
    });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// POST /api/simulation/start (UI trigger)
router.post("/simulation/start", async (req, res) => {
  try {
    const { location_id, evse_uid, connector_id, token, response_url } = req.body || {};

    // Default token if not provided
    const sessionToken = {
      country_code: simulator.countryCode,
      party_id: simulator.partyId,
      uid: "TOK-SIM-001",
      type: "RFID",
      contract_id: "CZK-CONTRACT-001",
      ...(token || {}),
    };
    sessionToken.issuer = sessionToken.issuer || "ChargeRoam";
    if (typeof sessionToken.valid !== "boolean") sessionToken.valid = true;
    sessionToken.whitelist = sessionToken.whitelist || "ALLOWED";
    sessionToken.last_updated = sessionToken.last_updated || new Date().toISOString();

    // If location_id is not specified, grab first available location
    let targetLocationId = location_id;
    if (!targetLocationId) {
      if (getConnectionStatus() === "CONNECTED") {
        const first = await OcpiLocation.findOne({}).lean();
        if (first) targetLocationId = first.id;
      } else {
        const first = Array.from(memoryLocations.values())[0];
        if (first) targetLocationId = first.id;
      }
    }

    if (!targetLocationId) {
      return res.status(400).json({
        success: false,
        error: "No charging locations available in CPO simulator. Please create a location first.",
      });
    }

    const payload = {
      response_url: response_url || `${CONFIG.baseUrl}/api/simulation/callback`,
      token: sessionToken,
      location_id: targetLocationId,
      evse_uid: evse_uid || null,
      connector_id: connector_id || null,
      authorization_reference: `AUTH-${crypto.randomUUID().slice(0, 8).toUpperCase()}`,
    };

    const outcome = await handleStartSessionCommand(payload);
    if (!outcome.isValid || outcome.response.result === "REJECTED") {
      return res.status(400).json({
        success: false,
        error: outcome.response.message?.[0]?.text || "Failed to start session",
        response: outcome.response,
      });
    }

    return res.json({
      success: true,
      message: outcome.response.message?.[0]?.text || "Session started successfully",
      session: outcome.session,
      simulation: getActiveSimulationState(),
    });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// POST /api/simulation/stop (UI trigger)
router.post("/simulation/stop", async (req, res) => {
  try {
    const stateData = getActiveSimulationState();
    const sessionId = req.body?.session_id || stateData.sessionId;

    if (!sessionId) {
      return res.status(400).json({ success: false, error: "No active session ID provided or found running." });
    }

    const outcome = await handleStopSessionCommand({
      session_id: sessionId,
      response_url: req.body?.response_url || `${CONFIG.baseUrl}/api/simulation/callback`,
    });

    if (!outcome.isValid || outcome.response.result === "REJECTED") {
      return res.status(400).json({
        success: false,
        error: outcome.response.message?.[0]?.text || "Failed to stop session",
        response: outcome.response,
      });
    }

    return res.json({
      success: true,
      message: outcome.response.message?.[0]?.text || "Session stopped successfully",
      session: outcome.session,
      cdr: outcome.cdr,
      simulation: getActiveSimulationState(),
    });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// POST /api/simulation/reset
router.post("/simulation/reset", (req, res) => {
  const resetState = resetSimulation();
  return res.json({
    success: true,
    message: "Simulation reset to IDLE",
    simulation: resetState,
  });
});

/* -------------------------------------------------------------------------- */
/* ADMIN OPERATIONS - FACTORY RESET / ERASE ALL SIMULATOR DATA               */
/* -------------------------------------------------------------------------- */

/* -------------------------------------------------------------------------- */
/* SUPER ADMIN: DATA RETENTION & BACKGROUND CLEANUP SCHEDULER                 */
/* -------------------------------------------------------------------------- */

// GET /api/admin/retention - Fetch current retention policy & last run status
router.get("/admin/retention", async (req, res) => {
  if (!req.user?.isSuperAdmin) {
    return res.status(403).json({ success: false, error: "Forbidden: Super Admin access required." });
  }
  try {
    const config = await getRetentionConfig();
    return res.json({
      success: true,
      config: {
        mode: config.mode,
        retentionDays: config.retentionDays,
        includeHandshakes: Boolean(config.includeHandshakes),
        dailyRunHour: config.dailyRunHour ?? 2,
        lastRunAt: config.lastRunAt || null,
        lastRunTrigger: config.lastRunTrigger || null,
        lastRunMode: config.lastRunMode || null,
        lastRunSummary: config.lastRunSummary || null,
        nextRunAt: computeNextRunAt(config),
      },
    });
  } catch (err) {
    return res.status(500).json({ success: false, error: "Failed to load retention config: " + err.message });
  }
});

// PUT /api/admin/retention - Update retention policy
router.put("/admin/retention", async (req, res) => {
  if (!req.user?.isSuperAdmin) {
    return res.status(403).json({ success: false, error: "Forbidden: Super Admin access required." });
  }
  try {
    const { mode, retentionDays, includeHandshakes, dailyRunHour } = req.body || {};
    const updated = await updateRetentionConfig({ mode, retentionDays, includeHandshakes, dailyRunHour });
    return res.json({
      success: true,
      message: "Data retention policy updated.",
      config: {
        mode: updated.mode,
        retentionDays: updated.retentionDays,
        includeHandshakes: Boolean(updated.includeHandshakes),
        dailyRunHour: updated.dailyRunHour ?? 2,
        lastRunAt: updated.lastRunAt || null,
        lastRunTrigger: updated.lastRunTrigger || null,
        lastRunMode: updated.lastRunMode || null,
        lastRunSummary: updated.lastRunSummary || null,
        nextRunAt: computeNextRunAt(updated),
      },
    });
  } catch (err) {
    return res.status(500).json({ success: false, error: "Failed to save retention config: " + err.message });
  }
});

// POST /api/admin/retention/run - Manually trigger retention cleanup now
router.post("/admin/retention/run", async (req, res) => {
  if (!req.user?.isSuperAdmin) {
    return res.status(403).json({ success: false, error: "Forbidden: Super Admin access required." });
  }
  try {
    const { mode, retentionDays } = req.body || {};
    const result = await runRetentionCleanup({
      trigger: "MANUAL",
      overrideMode: mode || null,
      overrideDays: retentionDays !== undefined && retentionDays !== null ? Number(retentionDays) : null,
    });
    const config = await getRetentionConfig();
    return res.json({
      success: true,
      result,
      config: {
        mode: config.mode,
        retentionDays: config.retentionDays,
        includeHandshakes: Boolean(config.includeHandshakes),
        dailyRunHour: config.dailyRunHour ?? 2,
        lastRunAt: config.lastRunAt || null,
        lastRunTrigger: config.lastRunTrigger || null,
        lastRunMode: config.lastRunMode || null,
        lastRunSummary: config.lastRunSummary || null,
        nextRunAt: computeNextRunAt(config),
      },
    });
  } catch (err) {
    return res.status(500).json({ success: false, error: "Manual cleanup failed: " + err.message });
  }
});

// POST /api/admin/clear-all-data - Password-protected factory reset (Super Admin only)
router.post("/admin/clear-all-data", async (req, res) => {
  try {
    if (!req.user || !req.user.isSuperAdmin) {
      return res.status(403).json({
        success: false,
        error: "Forbidden: Only Super Admin can perform a full factory reset.",
      });
    }
    const { password } = req.body || {};

    if (!password || !verifyPassword(password)) {
      return res.status(401).json({
        success: false,
        error: "Invalid administrator password. Data was not erased.",
      });
    }

    // 1. Wipe all DB collections if MongoDB is connected
    if (getConnectionStatus() === "CONNECTED") {
      await Promise.allSettled([
        OcpiConnectionProfile.deleteMany({}),
        OcpiEndpoint.deleteMany({}),
        OcpiVersion.deleteMany({}),
        OcpiApiLog.deleteMany({}),
        OcpiLocation.deleteMany({}),
        OcpiTariff.deleteMany({}),
        OcpiSession.deleteMany({}),
        OcpiCdr.deleteMany({}),
        OcpiToken.deleteMany({}),
        OcpiEmspTariff.deleteMany({}),
        OcpiEmspLocation.deleteMany({}),
        OcpiEmspSession.deleteMany({}),
        OcpiEmspCdr.deleteMany({}),
      ]);
    }

    // 2. Clear all in-memory collections & maps
    memorySessions.clear();
    memoryCdrs.clear();
    memoryTokens.clear();
    if (memoryCommands && typeof memoryCommands.clear === "function") {
      memoryCommands.clear();
    }
    if (memoryChargingProfiles && typeof memoryChargingProfiles.clear === "function") {
      memoryChargingProfiles.clear();
    }
    memoryLocations.clear();
    memoryTariffs.clear();

    // 3. Reset in-memory simulator connection state
    state.status = "DISCONNECTED";
    state.activeProfileId = null;
    state.partnerRoles = [];
    state.remoteToken = null;
    state.localToken = CONFIG.localToken;
    state.bootstrapToken = CONFIG.inboundBootstrapToken;
    state.remoteVersionsUrl = null;
    state.remoteCredentialsUrl = null;
    state.partnerLocationsUrl = null;
    state.lastError = null;
    state.partnerEndpoints = [];

    // 4. Reset simulation lifecycle operations & memory logs
    clearMemoryLogs();
    if (typeof resetSimulation === "function") resetSimulation();
    if (typeof clearSimulationOperations === "function") clearSimulationOperations();

    // 5. Restore baseline default tariff
    if (typeof ensureDefaultTariff === "function") {
      await ensureDefaultTariff();
    }

    return res.json({
      success: true,
      message: "All simulator data, handshake connections, profiles, charging sessions, and logs have been completely erased.",
    });
  } catch (err) {
    console.error("[Admin] Error erasing simulator data:", err);
    return res.status(500).json({
      success: false,
      error: "Failed to erase simulator data: " + err.message,
    });
  }
});

module.exports = router;
