const express = require("express");
const router = express.Router();
const User = require("../models/User");
const UserActivity = require("../models/UserActivity");
const OcpiConnectionProfile = require("../models/OcpiConnectionProfile");
const { OcpiLocation } = require("../models/OcpiLocation");
const { getConnectionStatus } = require("../db/connection");
const { AUTH_CREDENTIALS, SUPER_ADMIN_ID } = require("../services/authService");
const { getMemoryActivities } = require("../services/userActivityService");

// Enforce Super Admin on all activity admin endpoints
router.use((req, res, next) => {
  if (!req.user || !req.user.isSuperAdmin) {
    return res.status(403).json({
      success: false,
      error: "Forbidden: Super Admin access required.",
    });
  }
  return next();
});

function escapeRegex(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function formatActivity(doc) {
  return {
    id: String(doc._id || doc.id || ""),
    userId: doc.userId,
    username: doc.username,
    displayName: doc.displayName || doc.username,
    role: doc.role || "USER",
    category: doc.category || "OTHER",
    action: doc.action || "ACTION",
    summary: doc.summary || "",
    method: doc.method || "",
    path: doc.path || "",
    statusCode: doc.statusCode || 200,
    success: Boolean(doc.success),
    targetId: doc.targetId || "",
    targetName: doc.targetName || "",
    details: doc.details ?? null,
    ipAddress: doc.ipAddress || "",
    userAgent: doc.userAgent || "",
    createdAt: doc.createdAt,
  };
}

/**
 * GET /api/admin/activity
 * Paginated, filterable activity audit feed + KPI stats.
 */
router.get("/", async (req, res) => {
  try {
    const userId = req.query.userId ? String(req.query.userId).trim() : "ALL";
    const category = req.query.category ? String(req.query.category).trim().toUpperCase() : "ALL";
    const action = req.query.action ? String(req.query.action).trim().toUpperCase() : "ALL";
    const successFilter = req.query.success ? String(req.query.success).trim().toLowerCase() : "ALL";
    const search = req.query.search ? String(req.query.search).trim() : "";
    const dateFrom = req.query.dateFrom ? String(req.query.dateFrom).trim() : "";
    const dateTo = req.query.dateTo ? String(req.query.dateTo).trim() : "";
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 25));

    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);

    // Fallback to in-memory buffer if MongoDB is disconnected
    if (getConnectionStatus() !== "CONNECTED") {
      let items = getMemoryActivities();
      if (userId && userId !== "ALL") items = items.filter((a) => String(a.userId) === userId);
      if (category && category !== "ALL") items = items.filter((a) => a.category === category);
      if (action && action !== "ALL") items = items.filter((a) => a.action === action);
      if (successFilter === "true") items = items.filter((a) => a.success === true);
      if (successFilter === "false") items = items.filter((a) => a.success === false);
      if (search) {
        const s = search.toLowerCase();
        items = items.filter((a) =>
          [a.username, a.displayName, a.summary, a.action, a.targetName, a.path]
            .some((v) => String(v || "").toLowerCase().includes(s))
        );
      }

      const allMem = getMemoryActivities();
      const todayMem = allMem.filter((a) => new Date(a.createdAt) >= startOfToday);
      const total = items.length;
      const paged = items.slice((page - 1) * limit, page * limit);

      return res.json({
        success: true,
        source: "MEMORY",
        activities: paged.map(formatActivity),
        total,
        page,
        limit,
        totalPages: Math.max(1, Math.ceil(total / limit)),
        stats: {
          totalEvents: allMem.length,
          loginsToday: todayMem.filter((a) => a.action === "LOGIN" && a.success).length,
          changesToday: todayMem.filter((a) => a.category !== "AUTH" && a.success).length,
          activeUsersToday: new Set(todayMem.filter((a) => a.userId !== "ANONYMOUS").map((a) => a.userId)).size,
          handshakesAdded: allMem.filter((a) => a.action === "HANDSHAKE_CREATED" && a.success).length,
          locationsAdded: allMem.filter((a) => a.action === "LOCATION_CREATED" && a.success).length,
        },
        users: [
          { id: SUPER_ADMIN_ID, username: AUTH_CREDENTIALS.username, displayName: "Super Admin", role: "SUPER_ADMIN" },
        ],
      });
    }

    const andConditions = [];
    if (userId && userId !== "ALL") {
      andConditions.push({ userId });
    }
    if (category && category !== "ALL") {
      andConditions.push({ category });
    }
    if (action && action !== "ALL") {
      andConditions.push({ action });
    }
    if (successFilter === "true") {
      andConditions.push({ success: true });
    } else if (successFilter === "false") {
      andConditions.push({ success: false });
    }
    if (dateFrom) {
      const fromDt = new Date(dateFrom);
      if (!isNaN(fromDt.getTime())) {
        andConditions.push({ createdAt: { $gte: fromDt } });
      }
    }
    if (dateTo) {
      const toDt = new Date(dateTo);
      if (!isNaN(toDt.getTime())) {
        // Include entire end date when passed as YYYY-MM-DD
        if (/^\d{4}-\d{2}-\d{2}$/.test(dateTo)) {
          toDt.setHours(23, 59, 59, 999);
        }
        andConditions.push({ createdAt: { $lte: toDt } });
      }
    }
    if (search) {
      const rx = escapeRegex(search);
      andConditions.push({
        $or: [
          { username: { $regex: rx, $options: "i" } },
          { displayName: { $regex: rx, $options: "i" } },
          { summary: { $regex: rx, $options: "i" } },
          { action: { $regex: rx, $options: "i" } },
          { targetId: { $regex: rx, $options: "i" } },
          { targetName: { $regex: rx, $options: "i" } },
          { path: { $regex: rx, $options: "i" } },
          { ipAddress: { $regex: rx, $options: "i" } },
        ],
      });
    }

    const query = andConditions.length ? { $and: andConditions } : {};

    const [
      total,
      docs,
      totalEvents,
      loginsToday,
      changesToday,
      activeUserIdsToday,
      handshakesAdded,
      locationsAdded,
      dbUsers,
    ] = await Promise.all([
      UserActivity.countDocuments(query),
      UserActivity.find(query)
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      UserActivity.countDocuments({}),
      UserActivity.countDocuments({ action: "LOGIN", success: true, createdAt: { $gte: startOfToday } }),
      UserActivity.countDocuments({ category: { $ne: "AUTH" }, success: true, createdAt: { $gte: startOfToday } }),
      UserActivity.distinct("userId", { userId: { $ne: "ANONYMOUS" }, createdAt: { $gte: startOfToday } }),
      UserActivity.countDocuments({ action: "HANDSHAKE_CREATED", success: true }),
      UserActivity.countDocuments({ action: "LOCATION_CREATED", success: true }),
      User.find({}).select("username displayName role isActive").sort({ username: 1 }).lean(),
    ]);

    const users = [
      { id: SUPER_ADMIN_ID, username: AUTH_CREDENTIALS.username, displayName: "Super Admin", role: "SUPER_ADMIN", isActive: true },
      ...dbUsers.map((u) => ({
        id: String(u._id),
        username: u.username,
        displayName: u.displayName || u.username,
        role: u.role || "USER",
        isActive: Boolean(u.isActive),
      })),
    ];

    return res.json({
      success: true,
      source: "MONGODB",
      activities: docs.map(formatActivity),
      total,
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(total / limit)),
      stats: {
        totalEvents,
        loginsToday,
        changesToday,
        activeUsersToday: activeUserIdsToday.length,
        handshakesAdded,
        locationsAdded,
      },
      users,
    });
  } catch (err) {
    return res.status(500).json({ success: false, error: "Failed to load user activity: " + err.message });
  }
});

/**
 * GET /api/admin/activity/summary
 * Per-user summary: has logged in, login count, handshakes added, locations added, total change actions, last activity.
 */
router.get("/summary", async (req, res) => {
  try {
    if (getConnectionStatus() !== "CONNECTED") {
      return res.json({
        success: true,
        source: "MEMORY",
        summaries: [],
      });
    }

    const [dbUsers, activityAgg, handshakeCounts, locationCounts] = await Promise.all([
      User.find({}).sort({ lastLoginAt: -1, createdAt: -1 }).lean(),
      UserActivity.aggregate([
        { $sort: { createdAt: -1 } },
        {
          $group: {
            _id: "$userId",
            loginCount: {
              $sum: { $cond: [{ $and: [{ $eq: ["$action", "LOGIN"] }, { $eq: ["$success", true] }] }, 1, 0] },
            },
            failedLoginCount: {
              $sum: { $cond: [{ $eq: ["$action", "LOGIN_FAILED"] }, 1, 0] },
            },
            handshakesAddedEvents: {
              $sum: { $cond: [{ $and: [{ $eq: ["$action", "HANDSHAKE_CREATED"] }, { $eq: ["$success", true] }] }, 1, 0] },
            },
            locationsAddedEvents: {
              $sum: { $cond: [{ $and: [{ $eq: ["$action", "LOCATION_CREATED"] }, { $eq: ["$success", true] }] }, 1, 0] },
            },
            totalChangeActions: {
              $sum: { $cond: [{ $and: [{ $ne: ["$category", "AUTH"] }, { $eq: ["$success", true] }] }, 1, 0] },
            },
            lastLoginAt: {
              $max: { $cond: [{ $and: [{ $eq: ["$action", "LOGIN"] }, { $eq: ["$success", true] }] }, "$createdAt", null] },
            },
            lastActivityAt: { $first: "$createdAt" },
            lastActivityAction: { $first: "$action" },
            lastActivityCategory: { $first: "$category" },
            lastActivitySummary: { $first: "$summary" },
          },
        },
      ]),
      OcpiConnectionProfile.aggregate([
        { $match: { userId: { $ne: null } } },
        { $group: { _id: "$userId", count: { $sum: 1 } } },
      ]),
      OcpiLocation.aggregate([
        { $match: { userId: { $ne: null } } },
        { $group: { _id: "$userId", count: { $sum: 1 } } },
      ]),
    ]);

    const aggMap = new Map(activityAgg.map((a) => [String(a._id), a]));
    const hsMap = new Map(handshakeCounts.map((x) => [String(x._id), x.count]));
    const locMap = new Map(locationCounts.map((x) => [String(x._id), x.count]));

    const buildSummaryRow = ({ id, username, displayName, role, isActive, dbLastLoginAt }) => {
      const agg = aggMap.get(id) || {};
      const lastLoginAt = agg.lastLoginAt || dbLastLoginAt || null;
      return {
        userId: id,
        username,
        displayName: displayName || username,
        role,
        isActive,
        hasLoggedIn: Boolean(lastLoginAt || (agg.loginCount || 0) > 0),
        lastLoginAt,
        loginCount: agg.loginCount || 0,
        handshakesCount: hsMap.get(id) || 0,
        handshakesAddedEvents: agg.handshakesAddedEvents || 0,
        locationsCount: locMap.get(id) || 0,
        locationsAddedEvents: agg.locationsAddedEvents || 0,
        totalChangeActions: agg.totalChangeActions || 0,
        lastActivityAt: agg.lastActivityAt || null,
        lastActivityAction: agg.lastActivityAction || "",
        lastActivityCategory: agg.lastActivityCategory || "",
        lastActivitySummary: agg.lastActivitySummary || "",
      };
    };

    const summaries = [
      buildSummaryRow({
        id: SUPER_ADMIN_ID,
        username: AUTH_CREDENTIALS.username,
        displayName: "Super Admin",
        role: "SUPER_ADMIN",
        isActive: true,
        dbLastLoginAt: null,
      }),
      ...dbUsers.map((u) =>
        buildSummaryRow({
          id: String(u._id),
          username: u.username,
          displayName: u.displayName || u.username,
          role: u.role || "USER",
          isActive: Boolean(u.isActive),
          dbLastLoginAt: u.lastLoginAt || null,
        })
      ),
    ];

    return res.json({
      success: true,
      source: "MONGODB",
      summaries,
    });
  } catch (err) {
    return res.status(500).json({ success: false, error: "Failed to load activity summary: " + err.message });
  }
});

/**
 * DELETE /api/admin/activity
 * Clear activity logs (optionally ?olderThanDays=N).
 */
router.delete("/", async (req, res) => {
  try {
    if (getConnectionStatus() !== "CONNECTED") {
      return res.json({ success: true, deletedCount: 0, message: "MongoDB not connected." });
    }
    const olderThanDays = req.query.olderThanDays ? Number(req.query.olderThanDays) : null;
    const filter = {};
    if (Number.isFinite(olderThanDays) && olderThanDays > 0) {
      filter.createdAt = { $lt: new Date(Date.now() - olderThanDays * 24 * 60 * 60 * 1000) };
    }
    const result = await UserActivity.deleteMany(filter);
    return res.json({
      success: true,
      deletedCount: result.deletedCount || 0,
      message: `Cleared ${result.deletedCount || 0} activity log(s).`,
    });
  } catch (err) {
    return res.status(500).json({ success: false, error: "Failed to clear activity logs: " + err.message });
  }
});

module.exports = router;
