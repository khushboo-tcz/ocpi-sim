const express = require("express");
const mongoose = require("mongoose");
const router = express.Router();
const User = require("../models/User");
const OcpiConnectionProfile = require("../models/OcpiConnectionProfile");
const { OcpiLocation } = require("../models/OcpiLocation");
const OcpiTariff = require("../models/OcpiTariff");
const OcpiSession = require("../models/OcpiSession");
const OcpiCdr = require("../models/OcpiCdr");
const OcpiToken = require("../models/OcpiToken");
const OcpiEndpoint = require("../models/OcpiEndpoint");
const OcpiEmspLocation = require("../models/OcpiEmspLocation");
const OcpiEmspTariff = require("../models/OcpiEmspTariff");
const OcpiEmspSession = require("../models/OcpiEmspSession");
const OcpiEmspCdr = require("../models/OcpiEmspCdr");
const OcpiApiLog = require("../models/OcpiApiLog");
const { getConnectionStatus } = require("../db/connection");
const { AUTH_CREDENTIALS, ALL_PAGES, hashPassword } = require("../services/authService");

// Enforce Super Admin on all routes in this router
router.use((req, res, next) => {
  if (!req.user || !req.user.isSuperAdmin) {
    return res.status(403).json({
      success: false,
      error: "Forbidden: Super Admin access required.",
    });
  }
  if (getConnectionStatus() !== "CONNECTED") {
    return res.status(503).json({
      success: false,
      error: "MongoDB must be connected to manage users.",
    });
  }
  return next();
});

function sanitizeAllowedPages(pages) {
  if (!Array.isArray(pages)) return ["handshakes", "cpo", "cpo-locations", "emsp", "logs"];
  return [...new Set(pages.map((p) => String(p).trim().toLowerCase()).filter((p) => ALL_PAGES.includes(p)))];
}

function sanitizeLimits(limits = {}) {
  const maxHandshakes = Number.isFinite(Number(limits.maxHandshakes))
    ? Math.max(0, Math.floor(Number(limits.maxHandshakes)))
    : 2;
  const maxCpoLocations = Number.isFinite(Number(limits.maxCpoLocations))
    ? Math.max(0, Math.floor(Number(limits.maxCpoLocations)))
    : 5;
  const maxActionsPerDay = Number.isFinite(Number(limits.maxActionsPerDay))
    ? Math.max(0, Math.floor(Number(limits.maxActionsPerDay)))
    : 100;
  return { maxHandshakes, maxCpoLocations, maxActionsPerDay };
}

function sanitizePermissions(perms = {}) {
  return {
    canCreateHandshake: perms.canCreateHandshake !== false,
    canDeleteHandshake: perms.canDeleteHandshake === true,
    canCreateLocation: perms.canCreateLocation !== false,
    canDeleteLocation: perms.canDeleteLocation === true,
    canPushLocations: perms.canPushLocations !== false,
    canPullEmspData: perms.canPullEmspData !== false,
    canRunCommands: perms.canRunCommands !== false,
  };
}

/**
 * GET /api/admin/users
 * List all onboarded users along with current utilization (handshakes, CPO locations, sessions, API logs).
 */
router.get("/", async (req, res) => {
  try {
    const users = await User.find({}).sort({ createdAt: -1 }).lean();

    const [handshakeCounts, locationCounts, cpoSessionCounts, emspSessionCounts, logCounts] = await Promise.all([
      OcpiConnectionProfile.aggregate([
        { $match: { userId: { $ne: null } } },
        { $group: { _id: "$userId", count: { $sum: 1 } } },
      ]),
      OcpiLocation.aggregate([
        { $match: { userId: { $ne: null } } },
        { $group: { _id: "$userId", count: { $sum: 1 } } },
      ]),
      OcpiSession.aggregate([
        { $match: { userId: { $ne: null } } },
        { $group: { _id: "$userId", count: { $sum: 1 } } },
      ]),
      OcpiEmspSession.aggregate([
        { $match: { userId: { $ne: null } } },
        { $group: { _id: "$userId", count: { $sum: 1 } } },
      ]),
      OcpiApiLog.aggregate([
        { $match: { userId: { $ne: null } } },
        { $group: { _id: "$userId", count: { $sum: 1 } } },
      ]),
    ]);

    const hsMap = new Map(handshakeCounts.map((x) => [String(x._id), x.count]));
    const locMap = new Map(locationCounts.map((x) => [String(x._id), x.count]));
    const cpoSesMap = new Map(cpoSessionCounts.map((x) => [String(x._id), x.count]));
    const emspSesMap = new Map(emspSessionCounts.map((x) => [String(x._id), x.count]));
    const logMap = new Map(logCounts.map((x) => [String(x._id), x.count]));

    const todayStr = new Date().toISOString().slice(0, 10);
    const formatted = users.map((u) => {
      const uid = String(u._id);
      const actionsToday = u.actionStats?.date === todayStr ? (u.actionStats?.count || 0) : 0;
      return {
        id: uid,
        username: u.username,
        displayName: u.displayName || u.username,
        role: u.role || "USER",
        isActive: Boolean(u.isActive),
        allowedPages: u.allowedPages || [],
        limits: {
          maxHandshakes: u.limits?.maxHandshakes ?? 2,
          maxCpoLocations: u.limits?.maxCpoLocations ?? 5,
          maxActionsPerDay: u.limits?.maxActionsPerDay ?? 100,
        },
        permissions: {
          canCreateHandshake: u.permissions?.canCreateHandshake !== false,
          canDeleteHandshake: u.permissions?.canDeleteHandshake === true,
          canCreateLocation: u.permissions?.canCreateLocation !== false,
          canDeleteLocation: u.permissions?.canDeleteLocation === true,
          canPushLocations: u.permissions?.canPushLocations !== false,
          canPullEmspData: u.permissions?.canPullEmspData !== false,
          canRunCommands: u.permissions?.canRunCommands !== false,
        },
        usage: {
          handshakes: hsMap.get(uid) || 0,
          cpoLocations: locMap.get(uid) || 0,
          sessions: (cpoSesMap.get(uid) || 0) + (emspSesMap.get(uid) || 0),
          logs: logMap.get(uid) || 0,
          actionsToday,
        },
        lastLoginAt: u.lastLoginAt || null,
        createdAt: u.createdAt,
        updatedAt: u.updatedAt,
      };
    });

    return res.json({
      success: true,
      count: formatted.length,
      allPages: ALL_PAGES,
      users: formatted,
    });
  } catch (err) {
    return res.status(500).json({ success: false, error: "Failed to list users: " + err.message });
  }
});

/**
 * POST /api/admin/users
 * Onboard a new user.
 */
router.post("/", async (req, res) => {
  try {
    const { username, displayName, password, isActive, allowedPages, limits, permissions } = req.body || {};
    const cleanUsername = String(username || "").trim().toLowerCase();

    if (!cleanUsername || cleanUsername.length < 3) {
      return res.status(400).json({ success: false, error: "Username must be at least 3 characters." });
    }
    if (cleanUsername === AUTH_CREDENTIALS.username.toLowerCase()) {
      return res.status(400).json({ success: false, error: "Cannot use the reserved Super Admin username." });
    }
    if (!password || String(password).length < 6) {
      return res.status(400).json({ success: false, error: "Password must be at least 6 characters." });
    }

    const existing = await User.findOne({ username: cleanUsername });
    if (existing) {
      return res.status(409).json({ success: false, error: `Username '${cleanUsername}' already exists.` });
    }

    const doc = new User({
      username: cleanUsername,
      displayName: String(displayName || "").trim() || cleanUsername,
      passwordHash: hashPassword(password),
      role: "USER",
      isActive: isActive !== false,
      allowedPages: sanitizeAllowedPages(allowedPages),
      limits: sanitizeLimits(limits),
      permissions: sanitizePermissions(permissions),
    });

    await doc.save();

    return res.status(201).json({
      success: true,
      message: `User '${doc.username}' onboarded successfully.`,
      user: {
        id: String(doc._id),
        username: doc.username,
        displayName: doc.displayName,
        isActive: doc.isActive,
        allowedPages: doc.allowedPages,
        limits: doc.limits,
      },
    });
  } catch (err) {
    return res.status(500).json({ success: false, error: "Failed to create user: " + err.message });
  }
});

/**
 * PUT /api/admin/users/:id
 * Update user details, password (optional), active status, allowed pages, and quotas.
 */
router.put("/:id", async (req, res) => {
  try {
    const { id } = req.params;
    if (!mongoose.isValidObjectId(id)) {
      return res.status(400).json({ success: false, error: "Invalid user ID." });
    }
    const doc = await User.findById(id);
    if (!doc) {
      return res.status(404).json({ success: false, error: "User not found." });
    }

    const { displayName, password, isActive, allowedPages, limits, permissions } = req.body || {};

    if (displayName !== undefined) {
      doc.displayName = String(displayName).trim() || doc.username;
    }
    if (password && String(password).trim().length > 0) {
      if (String(password).length < 6) {
        return res.status(400).json({ success: false, error: "New password must be at least 6 characters." });
      }
      doc.passwordHash = hashPassword(password);
    }
    if (typeof isActive === "boolean") {
      doc.isActive = isActive;
    }
    if (allowedPages !== undefined) {
      doc.allowedPages = sanitizeAllowedPages(allowedPages);
    }
    if (limits !== undefined) {
      doc.limits = sanitizeLimits(limits);
    }
    if (permissions !== undefined) {
      doc.permissions = sanitizePermissions(permissions);
    }

    await doc.save();

    return res.json({
      success: true,
      message: `User '${doc.username}' updated successfully.`,
      user: {
        id: String(doc._id),
        username: doc.username,
        displayName: doc.displayName,
        isActive: doc.isActive,
        allowedPages: doc.allowedPages,
        limits: doc.limits,
      },
    });
  } catch (err) {
    return res.status(500).json({ success: false, error: "Failed to update user: " + err.message });
  }
});

/**
 * DELETE /api/admin/users/:id
 * Delete a user (and optionally delete all their simulator data if ?deleteData=true).
 */
router.delete("/:id", async (req, res) => {
  try {
    const { id } = req.params;
    if (!mongoose.isValidObjectId(id)) {
      return res.status(400).json({ success: false, error: "Invalid user ID." });
    }
    const doc = await User.findByIdAndDelete(id);
    if (!doc) {
      return res.status(404).json({ success: false, error: "User not found." });
    }

    const deleteData = req.query.deleteData === "true" || req.body?.deleteData === true;
    if (deleteData) {
      const profiles = await OcpiConnectionProfile.find({ userId: id }).select("_id").lean();
      const profileIds = profiles.map((p) => p._id);

      await Promise.all([
        OcpiConnectionProfile.deleteMany({ userId: id }),
        OcpiEndpoint.deleteMany({ $or: [{ userId: id }, { profileId: { $in: profileIds } }] }),
        OcpiLocation.deleteMany({ userId: id }),
        OcpiTariff.deleteMany({ userId: id }),
        OcpiSession.deleteMany({ userId: id }),
        OcpiCdr.deleteMany({ userId: id }),
        OcpiToken.deleteMany({ userId: id }),
        OcpiEmspLocation.deleteMany({ $or: [{ userId: id }, { connectionProfileId: { $in: profileIds } }] }),
        OcpiEmspTariff.deleteMany({ $or: [{ userId: id }, { connectionProfileId: { $in: profileIds } }] }),
        OcpiEmspSession.deleteMany({ $or: [{ userId: id }, { connectionProfileId: { $in: profileIds } }] }),
        OcpiEmspCdr.deleteMany({ $or: [{ userId: id }, { connectionProfileId: { $in: profileIds } }] }),
        OcpiApiLog.deleteMany({ $or: [{ userId: id }, { profileId: { $in: profileIds } }] }),
      ]);
    }

    return res.json({
      success: true,
      message: `User '${doc.username}' deleted${deleteData ? " along with all their simulator data" : ""}.`,
    });
  } catch (err) {
    return res.status(500).json({ success: false, error: "Failed to delete user: " + err.message });
  }
});

module.exports = router;
