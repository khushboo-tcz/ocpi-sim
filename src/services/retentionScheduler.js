const { getConnectionStatus } = require("../db/connection");
const RetentionConfig = require("../models/RetentionConfig");
const OcpiApiLog = require("../models/OcpiApiLog");
const OcpiSession = require("../models/OcpiSession");
const OcpiCdr = require("../models/OcpiCdr");
const { OcpiLocation } = require("../models/OcpiLocation");
const OcpiTariff = require("../models/OcpiTariff");
const OcpiToken = require("../models/OcpiToken");
const OcpiEmspLocation = require("../models/OcpiEmspLocation");
const OcpiEmspTariff = require("../models/OcpiEmspTariff");
const OcpiEmspSession = require("../models/OcpiEmspSession");
const OcpiEmspCdr = require("../models/OcpiEmspCdr");
const OcpiConnectionProfile = require("../models/OcpiConnectionProfile");
const OcpiEndpoint = require("../models/OcpiEndpoint");
const OcpiVersion = require("../models/OcpiVersion");
const UserActivity = require("../models/UserActivity");
const { clearMemoryLogs } = require("./logger");
const { clearMemoryActivities } = require("./userActivityService");

let schedulerTimer = null;
let isRunningCleanup = false;

/**
 * Load (or initialize) the singleton retention config from MongoDB.
 */
async function getRetentionConfig() {
  if (getConnectionStatus() !== "CONNECTED") {
    return {
      mode: "NO_EXPIRY",
      retentionDays: 7,
      includeHandshakes: false,
      dailyRunHour: 2,
      lastRunAt: null,
      lastRunTrigger: null,
      lastRunMode: null,
      lastRunSummary: null,
    };
  }
  let doc = await RetentionConfig.findOne({ key: "DEFAULT" });
  if (!doc) {
    doc = await RetentionConfig.create({
      key: "DEFAULT",
      mode: "ALL_DATA",
      retentionDays: 7,
      includeHandshakes: false,
      dailyRunHour: 2,
    });
  }
  return doc;
}

/**
 * Update retention configuration.
 */
async function updateRetentionConfig({ mode, retentionDays, includeHandshakes, dailyRunHour } = {}) {
  const doc = await getRetentionConfig();
  if (mode && ["NO_EXPIRY", "LOGS_ONLY", "ALL_DATA"].includes(String(mode).toUpperCase())) {
    doc.mode = String(mode).toUpperCase();
  }
  if (retentionDays !== undefined && Number.isFinite(Number(retentionDays))) {
    doc.retentionDays = Math.min(365, Math.max(0, Math.floor(Number(retentionDays))));
  }
  if (typeof includeHandshakes === "boolean") {
    doc.includeHandshakes = includeHandshakes;
  }
  if (dailyRunHour !== undefined && Number.isFinite(Number(dailyRunHour))) {
    doc.dailyRunHour = Math.min(23, Math.max(0, Math.floor(Number(dailyRunHour))));
  }
  if (typeof doc.save === "function") {
    await doc.save();
  }
  return doc;
}

/**
 * Compute next scheduled daily run timestamp.
 */
function computeNextRunAt(config) {
  if (!config || config.mode === "NO_EXPIRY") return null;
  const now = new Date();
  const next = new Date(now);
  const hour = Number.isFinite(Number(config.dailyRunHour)) ? Number(config.dailyRunHour) : 2;
  next.setHours(hour, 0, 0, 0);
  if (next.getTime() <= now.getTime()) {
    next.setDate(next.getDate() + 1);
  }
  return next.toISOString();
}

/**
 * Execute cleanup based on current config (or manual overrides).
 * - mode: "NO_EXPIRY" | "LOGS_ONLY" | "ALL_DATA"
 * - retentionDays: 0 deletes all matching records regardless of age; >0 deletes records older than N days
 */
async function runRetentionCleanup({ trigger = "SCHEDULED", overrideMode = null, overrideDays = null } = {}) {
  if (getConnectionStatus() !== "CONNECTED") {
    return { skipped: true, reason: "MongoDB not connected" };
  }
  if (isRunningCleanup) {
    return { skipped: true, reason: "Cleanup already in progress" };
  }

  isRunningCleanup = true;
  try {
    const config = await getRetentionConfig();
    const effectiveMode = overrideMode || config.mode;
    const effectiveDays = overrideDays !== null && overrideDays !== undefined
      ? Math.max(0, Math.floor(Number(overrideDays)))
      : (config.retentionDays ?? 7);

    if (effectiveMode === "NO_EXPIRY") {
      return {
        skipped: true,
        mode: "NO_EXPIRY",
        reason: "Data retention is set to No Expiry. No records were deleted.",
      };
    }

    const cutoffDate = effectiveDays > 0
      ? new Date(Date.now() - effectiveDays * 24 * 60 * 60 * 1000)
      : null;

    const logFilter = cutoffDate ? { timestamp: { $lt: cutoffDate } } : {};
    const activityFilter = cutoffDate ? { createdAt: { $lt: cutoffDate } } : {};
    const docFilter = cutoffDate ? { updatedAt: { $lt: cutoffDate } } : {};

    const deleted = {
      apiLogs: 0,
      userActivities: 0,
      cpoSessions: 0,
      cpoCdrs: 0,
      cpoLocations: 0,
      cpoTariffs: 0,
      cpoTokens: 0,
      emspLocations: 0,
      emspTariffs: 0,
      emspSessions: 0,
      emspCdrs: 0,
      handshakes: 0,
    };

    // Always clean traffic logs & user activity logs in LOGS_ONLY and ALL_DATA modes
    const [logRes, activityRes] = await Promise.all([
      OcpiApiLog.deleteMany(logFilter),
      UserActivity.deleteMany(activityFilter),
    ]);
    deleted.apiLogs = logRes.deletedCount || 0;
    deleted.userActivities = activityRes.deletedCount || 0;
    if (!cutoffDate) {
      clearMemoryLogs();
      clearMemoryActivities();
    }

    if (effectiveMode === "ALL_DATA") {
      const [
        cpoSesRes,
        cpoCdrRes,
        cpoLocRes,
        cpoTarRes,
        cpoTokRes,
        emspLocRes,
        emspTarRes,
        emspSesRes,
        emspCdrRes,
      ] = await Promise.all([
        OcpiSession.deleteMany(docFilter),
        OcpiCdr.deleteMany(docFilter),
        OcpiLocation.deleteMany(docFilter),
        OcpiTariff.deleteMany(docFilter),
        OcpiToken.deleteMany(docFilter),
        OcpiEmspLocation.deleteMany(docFilter),
        OcpiEmspTariff.deleteMany(docFilter),
        OcpiEmspSession.deleteMany(docFilter),
        OcpiEmspCdr.deleteMany(docFilter),
      ]);

      deleted.cpoSessions = cpoSesRes.deletedCount || 0;
      deleted.cpoCdrs = cpoCdrRes.deletedCount || 0;
      deleted.cpoLocations = cpoLocRes.deletedCount || 0;
      deleted.cpoTariffs = cpoTarRes.deletedCount || 0;
      deleted.cpoTokens = cpoTokRes.deletedCount || 0;
      deleted.emspLocations = emspLocRes.deletedCount || 0;
      deleted.emspTariffs = emspTarRes.deletedCount || 0;
      deleted.emspSessions = emspSesRes.deletedCount || 0;
      deleted.emspCdrs = emspCdrRes.deletedCount || 0;

      if (config.includeHandshakes) {
        const oldProfiles = await OcpiConnectionProfile.find(docFilter).select("_id").lean();
        const oldIds = oldProfiles.map((p) => p._id);
        if (oldIds.length) {
          await Promise.all([
            OcpiEndpoint.deleteMany({ profileId: { $in: oldIds } }),
            OcpiVersion.deleteMany({ profileId: { $in: oldIds } }),
            OcpiConnectionProfile.deleteMany({ _id: { $in: oldIds } }),
          ]);
          deleted.handshakes = oldIds.length;
        }
      }
    }

    const totalDeleted = Object.values(deleted).reduce((a, b) => a + b, 0);
    const summary = {
      mode: effectiveMode,
      retentionDays: effectiveDays,
      cutoffDate: cutoffDate ? cutoffDate.toISOString() : "ALL (immediate purge)",
      totalDeleted,
      deleted,
    };

    config.lastRunAt = new Date();
    config.lastRunTrigger = trigger;
    config.lastRunMode = effectiveMode;
    config.lastRunSummary = summary;
    if (typeof config.save === "function") {
      await config.save();
    }

    console.log(`[RetentionScheduler] ${trigger} cleanup (${effectiveMode}, >${effectiveDays}d) removed ${totalDeleted} record(s).`);
    return { skipped: false, ...summary };
  } finally {
    isRunningCleanup = false;
  }
}

/**
 * Start the daily background scheduler (checks every 30 minutes if today's scheduled run is due).
 */
function startRetentionScheduler() {
  if (schedulerTimer) return;

  const checkAndRun = async () => {
    try {
      if (getConnectionStatus() !== "CONNECTED") return;
      const config = await getRetentionConfig();
      if (!config || config.mode === "NO_EXPIRY") return;

      const now = new Date();
      const targetHour = Number.isFinite(Number(config.dailyRunHour)) ? Number(config.dailyRunHour) : 2;

      // Check if we've reached today's scheduled hour and haven't run in the last 20 hours
      const msSinceLast = config.lastRunAt ? (now.getTime() - new Date(config.lastRunAt).getTime()) : Infinity;
      const dueByTime = now.getHours() >= targetHour && msSinceLast > 20 * 60 * 60 * 1000;
      const overdue = msSinceLast > 24 * 60 * 60 * 1000;

      if (dueByTime || overdue) {
        await runRetentionCleanup({ trigger: "SCHEDULED" });
      }
    } catch (err) {
      console.error("[RetentionScheduler] Daily check error:", err.message);
    }
  };

  // Run an initial check 30s after server boot, then every 30 minutes
  setTimeout(checkAndRun, 30 * 1000);
  schedulerTimer = setInterval(checkAndRun, 30 * 60 * 1000);
  if (typeof schedulerTimer.unref === "function") {
    schedulerTimer.unref();
  }
  console.log("[RetentionScheduler] Daily background retention scheduler started.");
}

module.exports = {
  getRetentionConfig,
  updateRetentionConfig,
  computeNextRunAt,
  runRetentionCleanup,
  startRetentionScheduler,
};
