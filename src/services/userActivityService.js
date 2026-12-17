const UserActivity = require("../models/UserActivity");
const { getConnectionStatus } = require("../db/connection");

const MAX_MEMORY_ACTIVITIES = 250;
const memoryActivities = [];

const SENSITIVE_KEYS = new Set([
  "password",
  "passwordhash",
  "newpassword",
  "token",
  "tokena",
  "tokenb",
  "tokenc",
  "authorization",
  "localtoken",
  "remotetoken",
  "bootstraptoken",
  "dataurl",
  "secret",
]);

function extractClientIp(req) {
  if (!req) return "";
  const forwarded = req.headers?.["x-forwarded-for"];
  if (typeof forwarded === "string" && forwarded.trim()) {
    return forwarded.split(",")[0].trim();
  }
  return String(req.ip || req.socket?.remoteAddress || "").replace(/^::ffff:/, "");
}

function sanitizeValue(value, depth = 0) {
  if (value === null || value === undefined) return value;
  if (depth > 3) return "[Truncated]";

  if (typeof value === "string") {
    if (value.startsWith("data:image/")) return "[Image Data]";
    return value.length > 300 ? value.slice(0, 300) + "…" : value;
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return value;
  }
  if (Array.isArray(value)) {
    if (value.length > 20) {
      return [...value.slice(0, 20).map((v) => sanitizeValue(v, depth + 1)), `… (+${value.length - 20} more)`];
    }
    return value.map((v) => sanitizeValue(v, depth + 1));
  }
  if (typeof value === "object") {
    const out = {};
    let count = 0;
    for (const [k, v] of Object.entries(value)) {
      if (count >= 30) {
        out._truncated = true;
        break;
      }
      if (SENSITIVE_KEYS.has(String(k).toLowerCase())) {
        out[k] = "[REDACTED]";
      } else {
        out[k] = sanitizeValue(v, depth + 1);
      }
      count += 1;
    }
    return out;
  }
  return String(value);
}

async function recordUserActivity({
  user = null,
  userId = null,
  username = null,
  displayName = null,
  role = null,
  category = "OTHER",
  action = "ACTION",
  summary = "",
  method = "",
  path = "",
  statusCode = 200,
  success = true,
  targetId = "",
  targetName = "",
  details = null,
  req = null,
} = {}) {
  const resolvedUserId = String(userId || user?.id || "ANONYMOUS");
  const resolvedUsername = String(username || user?.username || "unknown");
  const resolvedDisplayName = String(displayName || user?.displayName || resolvedUsername);
  const resolvedRole = String(role || user?.role || (user?.isSuperAdmin ? "SUPER_ADMIN" : "USER"));

  const entry = {
    userId: resolvedUserId,
    username: resolvedUsername,
    displayName: resolvedDisplayName,
    role: resolvedRole,
    category: String(category || "OTHER").toUpperCase(),
    action: String(action || "ACTION").toUpperCase(),
    summary: String(summary || `${method} ${path}`).slice(0, 500),
    method: String(method || req?.method || "").toUpperCase(),
    path: String(path || req?.originalUrl || req?.path || "").slice(0, 300),
    statusCode: Number(statusCode) || 200,
    success: Boolean(success),
    targetId: targetId ? String(targetId).slice(0, 120) : "",
    targetName: targetName ? String(targetName).slice(0, 180) : "",
    details: details !== null && details !== undefined ? sanitizeValue(details) : null,
    ipAddress: req ? extractClientIp(req) : "",
    userAgent: req ? String(req.headers?.["user-agent"] || "").slice(0, 240) : "",
    createdAt: new Date(),
  };

  memoryActivities.unshift({ id: `mem-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, ...entry });
  if (memoryActivities.length > MAX_MEMORY_ACTIVITIES) {
    memoryActivities.length = MAX_MEMORY_ACTIVITIES;
  }

  if (getConnectionStatus() !== "CONNECTED") {
    return entry;
  }

  try {
    const doc = await UserActivity.create(entry);
    return doc;
  } catch (err) {
    console.warn("[UserActivity] Failed to persist activity:", err.message);
    return entry;
  }
}

function getMemoryActivities() {
  return memoryActivities;
}

function clearMemoryActivities() {
  memoryActivities.length = 0;
}

/**
 * Classify a mutating /api/* request into structured activity metadata.
 */
function classifyApiActivity(req, responseBody) {
  const method = String(req.method || "").toUpperCase();
  const fullPath = String(req.path || "").toLowerCase();
  const body = req.body && typeof req.body === "object" ? req.body : {};
  const resObj = responseBody && typeof responseBody === "object" ? responseBody : {};

  // 1. Handshakes & Connections
  if (method === "POST" && (fullPath === "/api/handshake" || fullPath === "/api/emsp/handshake")) {
    const simRole = String(body.simulatorRole || (fullPath.includes("/emsp/") ? "EMSP" : "CPO")).toUpperCase();
    const partnerUrl = body.remoteVersionsUrl || body.versionsUrl || body.emspVersionsUrl || "";
    const partyLabel = body.partyName || body.remotePartyId || partnerUrl || "remote party";
    const profileId = resObj.profileId || resObj.profile?._id || resObj.connectionProfileId || "";
    return {
      category: "HANDSHAKE",
      action: "HANDSHAKE_CREATED",
      summary: `Initiated ${simRole} handshake with ${partyLabel}`,
      targetId: String(profileId || ""),
      targetName: String(partyLabel),
      details: { simulatorRole: simRole, remoteVersionsUrl: partnerUrl, mode: body.mode || body.direction || "" },
    };
  }

  if (method === "POST" && fullPath === "/api/connections/select") {
    const profileId = body.profileId || body.id || "";
    return {
      category: "HANDSHAKE",
      action: "HANDSHAKE_SELECTED",
      summary: `Switched active handshake connection${profileId ? ` (${profileId})` : ""}`,
      targetId: String(profileId),
      targetName: String(resObj.profile?.partyName || profileId),
      details: { profileId },
    };
  }

  if (method === "PUT" && /^\/api\/connections\/[^/]+\/identity$/.test(fullPath)) {
    const id = fullPath.split("/")[3] || "";
    const identity = [body.countryCode, body.partyId].filter(Boolean).join("-");
    return {
      category: "HANDSHAKE",
      action: "HANDSHAKE_UPDATED",
      summary: `Updated handshake identity${identity ? ` to ${identity}` : ""}`,
      targetId: id,
      targetName: identity || id,
      details: body,
    };
  }

  if (method === "PUT" && /^\/api\/connections\/[^/]+\/assign$/.test(fullPath)) {
    const id = fullPath.split("/")[3] || "";
    return {
      category: "HANDSHAKE",
      action: "HANDSHAKE_ASSIGNED",
      summary: `Updated user assignments for handshake ${id}`,
      targetId: id,
      targetName: id,
      details: { assignedUserIds: body.assignedUserIds || body.userIds || [] },
    };
  }

  if (method === "DELETE" && (/^\/api\/connections\/[^/]+$/.test(fullPath) || /^\/api\/emsp\/handshake\/[^/]+$/.test(fullPath))) {
    const parts = fullPath.split("/");
    const id = parts[parts.length - 1] || "";
    return {
      category: "HANDSHAKE",
      action: "HANDSHAKE_DELETED",
      summary: `Deleted handshake connection (${id})`,
      targetId: id,
      targetName: id,
      details: { deletedId: id },
    };
  }

  // 2. CPO Locations & EVSEs
  if (method === "POST" && (fullPath === "/api/cpo/locations" || fullPath === "/api/locations/direct")) {
    const loc = resObj.location || resObj.data || body;
    const locId = loc?.id || loc?._id || body.id || "";
    const locName = loc?.name || body.name || locId || "New Location";
    return {
      category: "LOCATION",
      action: "LOCATION_CREATED",
      summary: `Added CPO location "${locName}"${locId ? ` (${locId})` : ""}`,
      targetId: String(locId),
      targetName: String(locName),
      details: {
        id: locId,
        name: locName,
        city: body.city || loc?.city || "",
        country: body.country || loc?.country || "",
        evseCount: Array.isArray(body.evses) ? body.evses.length : undefined,
      },
    };
  }

  if (method === "PUT" && /^\/api\/cpo\/locations\/[^/]+\/assign$/.test(fullPath)) {
    const id = fullPath.split("/")[4] || "";
    return {
      category: "LOCATION",
      action: "LOCATION_ASSIGNED",
      summary: `Updated user assignments for CPO location ${id}`,
      targetId: id,
      targetName: id,
      details: { assignedUserIds: body.assignedUserIds || body.userIds || [] },
    };
  }

  if (method === "PUT" && /^\/api\/cpo\/locations\/[^/]+$/.test(fullPath)) {
    const id = fullPath.split("/")[4] || "";
    const locName = body.name || resObj.location?.name || id;
    return {
      category: "LOCATION",
      action: "LOCATION_UPDATED",
      summary: `Updated CPO location "${locName}" (${id})`,
      targetId: id,
      targetName: String(locName),
      details: { id, name: locName, city: body.city || "", address: body.address || "" },
    };
  }

  if (method === "DELETE" && /^\/api\/cpo\/locations(\/[^/]+)?$/.test(fullPath)) {
    const parts = fullPath.split("/");
    const id = parts[4] || "";
    return {
      category: "LOCATION",
      action: "LOCATION_DELETED",
      summary: id ? `Deleted CPO location (${id})` : "Deleted all CPO locations",
      targetId: id || "ALL",
      targetName: id || "All CPO Locations",
      details: { locationId: id || "ALL" },
    };
  }

  if (method === "POST" && /^\/api\/cpo\/locations(\/[^/]+)?\/push$/.test(fullPath)) {
    const parts = fullPath.split("/");
    const id = parts.length === 6 ? parts[4] : "";
    return {
      category: "LOCATION",
      action: "LOCATION_PUSHED",
      summary: id ? `Pushed CPO location (${id}) to eMSP` : "Pushed all CPO locations to eMSP",
      targetId: id || "ALL",
      targetName: id || "All Locations",
      details: { locationId: id || "ALL", profileId: body.profileId || "" },
    };
  }

  if (method === "POST" && /^\/api\/cpo\/locations\/[^/]+\/evses\/[^/]+\/status$/.test(fullPath)) {
    const parts = fullPath.split("/");
    const locId = parts[4] || "";
    const evseUid = parts[6] || "";
    const status = body.status || "";
    return {
      category: "LOCATION",
      action: "EVSE_STATUS_UPDATED",
      summary: `Changed EVSE ${evseUid} status at location ${locId} to ${status || "updated"}`,
      targetId: `${locId}/${evseUid}`,
      targetName: evseUid,
      details: { locationId: locId, evseUid, status },
    };
  }

  // 3. CPO Tariffs, Sessions, CDRs, Tokens
  if (method === "POST" && fullPath === "/api/cpo/tariffs") {
    const tid = body.id || resObj.tariff?.id || "";
    return {
      category: "CPO",
      action: "TARIFF_SAVED",
      summary: `Created/updated CPO tariff${tid ? ` (${tid})` : ""}`,
      targetId: String(tid),
      targetName: String(tid || "Tariff"),
      details: { id: tid, currency: body.currency || "" },
    };
  }

  if (method === "POST" && /^\/api\/cpo\/sessions\/[^/]+\/close$/.test(fullPath)) {
    const id = fullPath.split("/")[4] || "";
    return {
      category: "CPO",
      action: "SESSION_CLOSED",
      summary: `Closed CPO charging session (${id})`,
      targetId: id,
      targetName: id,
      details: { sessionId: id },
    };
  }

  if (method === "POST" && fullPath === "/api/cpo/sessions") {
    const sid = body.id || resObj.session?.id || "";
    return {
      category: "CPO",
      action: "SESSION_CREATED",
      summary: `Created/pushed CPO session${sid ? ` (${sid})` : ""}`,
      targetId: String(sid),
      targetName: String(sid || "Session"),
      details: { id: sid },
    };
  }

  if (method === "POST" && fullPath === "/api/cpo/cdrs") {
    const cid = body.id || resObj.cdr?.id || "";
    return {
      category: "CPO",
      action: "CDR_CREATED",
      summary: `Created/pushed CPO CDR${cid ? ` (${cid})` : ""}`,
      targetId: String(cid),
      targetName: String(cid || "CDR"),
      details: { id: cid },
    };
  }

  if (method === "POST" && fullPath === "/api/cpo/tokens") {
    const uid = body.uid || resObj.token?.uid || "";
    return {
      category: "CPO",
      action: "TOKEN_SAVED",
      summary: `Saved CPO RFID/App token${uid ? ` (${uid})` : ""}`,
      targetId: String(uid),
      targetName: String(uid || "Token"),
      details: { uid, type: body.type || "" },
    };
  }

  // 4. eMSP Actions
  if (method === "POST" && (fullPath === "/api/emsp/locations/pull" || fullPath === "/api/emsp/tariffs/pull")) {
    const resource = fullPath.includes("tariffs") ? "tariffs" : "locations";
    return {
      category: "EMSP",
      action: resource === "tariffs" ? "EMSP_TARIFFS_PULLED" : "EMSP_LOCATIONS_PULLED",
      summary: `Pulled eMSP ${resource} from connected CPO`,
      targetId: String(body.profileId || body.connectionProfileId || ""),
      targetName: resource,
      details: { profileId: body.profileId || body.connectionProfileId || "" },
    };
  }

  if (method === "DELETE" && /^\/api\/emsp\/locations(\/[^/]+)?$/.test(fullPath)) {
    const parts = fullPath.split("/");
    const id = parts[4] || "";
    return {
      category: "EMSP",
      action: "EMSP_LOCATION_DELETED",
      summary: id ? `Deleted cached eMSP location (${id})` : "Cleared all cached eMSP locations",
      targetId: id || "ALL",
      targetName: id || "All eMSP Locations",
      details: { locationId: id || "ALL" },
    };
  }

  if (
    method === "POST" &&
    (fullPath === "/api/emsp/commands/start" || fullPath === "/api/emsp/commands/stop" || fullPath === "/api/commands/send")
  ) {
    const cmd = fullPath.endsWith("/start")
      ? "START_SESSION"
      : fullPath.endsWith("/stop")
      ? "STOP_SESSION"
      : String(body.command || "COMMAND").toUpperCase();
    return {
      category: "EMSP",
      action: "COMMAND_SENT",
      summary: `Sent OCPI ${cmd} command${body.location_id ? ` for location ${body.location_id}` : ""}`,
      targetId: String(body.session_id || body.evse_uid || body.location_id || ""),
      targetName: cmd,
      details: { command: cmd, location_id: body.location_id || "", evse_uid: body.evse_uid || "", session_id: body.session_id || "" },
    };
  }

  // 5. Simulation Controls
  if (fullPath.startsWith("/api/simulation/")) {
    const sub = fullPath.replace("/api/simulation/", "");
    const actionMap = {
      start: { action: "SIMULATION_STARTED", summary: "Started charging session simulation" },
      stop: { action: "SIMULATION_STOPPED", summary: "Stopped charging session simulation" },
      reset: { action: "SIMULATION_RESET", summary: "Reset simulation state" },
      config: { action: "SIMULATION_CONFIG_UPDATED", summary: "Updated simulation configuration" },
      "test-auth": { action: "SIMULATION_TEST_AUTH", summary: "Ran token authorization test" },
      logs: { action: "SIMULATION_LOGS_CLEARED", summary: "Cleared simulation logs" },
    };
    const info = actionMap[sub] || { action: `SIMULATION_${sub.toUpperCase().replace(/[^A-Z0-9]/g, "_")}`, summary: `Performed simulation action (${sub})` };
    return {
      category: "SIMULATION",
      action: info.action,
      summary: info.summary,
      targetId: String(body.sessionId || body.evseUid || ""),
      targetName: sub,
      details: body,
    };
  }

  // 6. Bug Reports
  if (fullPath.startsWith("/api/bugs")) {
    if (method === "POST" && fullPath === "/api/bugs") {
      const bugKey = resObj.bug?.bugKey || "";
      const title = body.title || resObj.bug?.title || "Bug Report";
      return {
        category: "BUGS",
        action: "BUG_REPORTED",
        summary: `Reported bug${bugKey ? ` ${bugKey}` : ""}: "${title}"`,
        targetId: String(bugKey || resObj.bug?.id || ""),
        targetName: String(title),
        details: { bugKey, category: body.category || "", severity: body.severity || "" },
      };
    }
    if (method === "PATCH" && /^\/api\/bugs\/[^/]+\/status$/.test(fullPath)) {
      const id = fullPath.split("/")[3] || "";
      const bugKey = resObj.bug?.bugKey || id;
      return {
        category: "BUGS",
        action: "BUG_STATUS_UPDATED",
        summary: `Updated bug ${bugKey} status to ${body.status || "updated"}`,
        targetId: String(bugKey),
        targetName: String(resObj.bug?.title || bugKey),
        details: { status: body.status || "", resolutionNotes: body.resolutionNotes || "" },
      };
    }
    if (method === "DELETE" && /^\/api\/bugs\/[^/]+$/.test(fullPath)) {
      const id = fullPath.split("/")[3] || "";
      return {
        category: "BUGS",
        action: "BUG_DELETED",
        summary: `Deleted bug report (${id})`,
        targetId: id,
        targetName: id,
        details: { deletedId: id },
      };
    }
  }

  // 7. Logs cleanup
  if (method === "DELETE" && fullPath === "/api/logs") {
    return {
      category: "LOGS",
      action: "LOGS_CLEARED",
      summary: "Cleared OCPI traffic logs",
      targetId: "LOGS",
      targetName: "Traffic Logs",
      details: req.query || {},
    };
  }

  // 8. Admin actions (Users, Retention, Factory Reset)
  if (fullPath.startsWith("/api/admin/users")) {
    if (method === "POST") {
      const uname = body.username || resObj.user?.username || "";
      return {
        category: "ADMIN",
        action: "USER_CREATED",
        summary: `Onboarded user @${uname}`,
        targetId: String(resObj.user?.id || uname),
        targetName: String(uname),
        details: { username: uname, displayName: body.displayName || "", allowedPages: body.allowedPages || [] },
      };
    }
    if (method === "PUT") {
      const id = fullPath.split("/")[4] || "";
      const uname = resObj.user?.username || body.displayName || id;
      return {
        category: "ADMIN",
        action: "USER_UPDATED",
        summary: `Updated user account (${uname})`,
        targetId: id,
        targetName: String(uname),
        details: { isActive: body.isActive, allowedPages: body.allowedPages, limits: body.limits },
      };
    }
    if (method === "DELETE") {
      const id = fullPath.split("/")[4] || "";
      return {
        category: "ADMIN",
        action: "USER_DELETED",
        summary: `Deleted user account (${id})`,
        targetId: id,
        targetName: id,
        details: { deleteData: req.query?.deleteData === "true" || body.deleteData === true },
      };
    }
  }

  if (fullPath.startsWith("/api/admin/retention")) {
    if (method === "PUT") {
      return {
        category: "ADMIN",
        action: "RETENTION_UPDATED",
        summary: `Updated data retention policy (${body.mode || "updated"})`,
        targetId: "RETENTION",
        targetName: String(body.mode || "Retention Policy"),
        details: body,
      };
    }
    if (method === "POST") {
      return {
        category: "ADMIN",
        action: "RETENTION_RUN",
        summary: `Triggered manual data retention cleanup`,
        targetId: "RETENTION",
        targetName: "Manual Cleanup",
        details: body,
      };
    }
  }

  if (fullPath === "/api/admin/clear-all-data" && method === "POST") {
    return {
      category: "ADMIN",
      action: "FACTORY_RESET",
      summary: "Executed full simulator factory reset",
      targetId: "FACTORY_RESET",
      targetName: "All Data",
      details: {},
    };
  }

  // Fallback for any other mutating API call
  return {
    category: "OTHER",
    action: `${method}_ACTION`,
    summary: `Performed ${method} ${req.path}`,
    targetId: "",
    targetName: req.path,
    details: body,
  };
}

/**
 * Express middleware that automatically logs every mutating /api/* action performed by authenticated users.
 */
function userActivityMiddleware(req, res, next) {
  const method = String(req.method || "").toUpperCase();
  if (!["POST", "PUT", "PATCH", "DELETE"].includes(method)) {
    return next();
  }
  if (!req.path.startsWith("/api/")) {
    return next();
  }
  // Auth endpoints (login/logout) are logged explicitly in authRoutes.js with richer context
  if (req.path.startsWith("/api/auth/")) {
    return next();
  }
  // Avoid logging activity-log clear or read-only log/schema validation calls
  if (req.path.startsWith("/api/admin/activity") || req.path === "/api/logs/validate" || req.path.startsWith("/api/validator")) {
    return next();
  }

  let responseBody;
  const originalJson = res.json.bind(res);
  res.json = (body) => {
    responseBody = body;
    return originalJson(body);
  };

  res.on("finish", () => {
    if (!req.user) return;
    const classified = classifyApiActivity(req, responseBody);
    const statusCode = res.statusCode || 200;
    const success = statusCode >= 200 && statusCode < 400;

    recordUserActivity({
      user: req.user,
      category: classified.category,
      action: classified.action,
      summary: success ? classified.summary : `${classified.summary} (Failed · HTTP ${statusCode})`,
      method,
      path: req.originalUrl || req.path,
      statusCode,
      success,
      targetId: classified.targetId,
      targetName: classified.targetName,
      details: success
        ? classified.details
        : { ...(classified.details || {}), error: responseBody?.error || responseBody?.message || `HTTP ${statusCode}` },
      req,
    }).catch(() => {});
  });

  return next();
}

module.exports = {
  extractClientIp,
  sanitizeValue,
  recordUserActivity,
  getMemoryActivities,
  clearMemoryActivities,
  classifyApiActivity,
  userActivityMiddleware,
};
