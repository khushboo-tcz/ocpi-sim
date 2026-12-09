const express = require("express");
const mongoose = require("mongoose");
const BugReport = require("../models/BugReport");
const { getConnectionStatus } = require("../db/connection");
const { verifyPassword } = require("../services/authService");

const router = express.Router();

const VALID_CATEGORIES = new Set([
  "HANDSHAKE",
  "CPO_DASHBOARD",
  "LOCATION_BUILDER",
  "EMSP_DASHBOARD",
  "SESSION_CDR",
  "TRAFFIC_LOGS",
  "AUTH_USERS",
  "API_OCPI",
  "UI_UX",
  "OTHER",
]);

const VALID_SEVERITIES = new Set(["LOW", "MEDIUM", "HIGH", "CRITICAL"]);
const VALID_STATUSES = new Set(["OPEN", "IN_PROGRESS", "RESOLVED"]);

function escapeRegex(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function formatBug(doc, includeAttachmentData = false) {
  return {
    id: String(doc._id),
    bugKey: doc.bugKey,
    title: doc.title,
    category: doc.category || "OTHER",
    severity: doc.severity || "MEDIUM",
    status: doc.status || "OPEN",
    endpoint: doc.endpoint || "",
    description: doc.description || "",
    expectedBehavior: doc.expectedBehavior || "",
    actualBehavior: doc.actualBehavior || "",
    attachments: Array.isArray(doc.attachments)
      ? doc.attachments.map((a, idx) => ({
          index: idx,
          name: a.name || `screenshot-${idx + 1}.png`,
          mimeType: a.mimeType || "image/png",
          sizeBytes: a.sizeBytes || 0,
          ...(includeAttachmentData ? { dataUrl: a.dataUrl } : {}),
        }))
      : [],
    reportedByUserId: doc.reportedByUserId,
    reportedByUsername: doc.reportedByUsername,
    reportedByName: doc.reportedByName || doc.reportedByUsername,
    resolutionNotes: doc.resolutionNotes || "",
    resolvedBy: doc.resolvedBy || null,
    resolvedAt: doc.resolvedAt || null,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

async function generateNextBugKey() {
  const latest = await BugReport.findOne({})
    .sort({ createdAt: -1 })
    .select("bugKey")
    .lean();
  let nextNum = 1001;
  if (latest?.bugKey) {
    const match = String(latest.bugKey).match(/BUG-(\d+)/i);
    if (match) {
      nextNum = Math.max(nextNum, parseInt(match[1], 10) + 1);
    }
  }
  const candidate = `BUG-${nextNum}`;
  const exists = await BugReport.exists({ bugKey: candidate });
  if (!exists) return candidate;
  return `BUG-${Date.now().toString().slice(-6)}`;
}

function requireDb(res) {
  if (getConnectionStatus() !== "CONNECTED") {
    res.status(503).json({
      error: "MongoDB is not connected. Bug tracker requires database connectivity.",
    });
    return false;
  }
  return true;
}

// GET /api/bugs - List reported bugs with filters & pagination (all authenticated users)
router.get("/", async (req, res) => {
  if (!requireDb(res)) return;

  try {
    const status = req.query.status ? String(req.query.status).toUpperCase() : "ALL";
    const severity = req.query.severity ? String(req.query.severity).toUpperCase() : "ALL";
    const category = req.query.category ? String(req.query.category).toUpperCase() : "ALL";
    const search = req.query.search ? String(req.query.search).trim() : "";
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 25));

    const andConditions = [];
    if (status !== "ALL" && VALID_STATUSES.has(status)) {
      andConditions.push({ status });
    }
    if (severity !== "ALL" && VALID_SEVERITIES.has(severity)) {
      andConditions.push({ severity });
    }
    if (category !== "ALL" && VALID_CATEGORIES.has(category)) {
      andConditions.push({ category });
    }
    if (search) {
      const rx = escapeRegex(search);
      andConditions.push({
        $or: [
          { bugKey: { $regex: rx, $options: "i" } },
          { title: { $regex: rx, $options: "i" } },
          { description: { $regex: rx, $options: "i" } },
          { endpoint: { $regex: rx, $options: "i" } },
          { reportedByUsername: { $regex: rx, $options: "i" } },
          { reportedByName: { $regex: rx, $options: "i" } },
          { resolutionNotes: { $regex: rx, $options: "i" } },
        ],
      });
    }

    const query = andConditions.length ? { $and: andConditions } : {};

    const [filteredTotal, totalAll, openCount, inProgressCount, resolvedCount, docs] = await Promise.all([
      BugReport.countDocuments(query),
      BugReport.countDocuments({}),
      BugReport.countDocuments({ status: "OPEN" }),
      BugReport.countDocuments({ status: "IN_PROGRESS" }),
      BugReport.countDocuments({ status: "RESOLVED" }),
      BugReport.find(query)
        .select("-attachments.dataUrl")
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
    ]);

    return res.json({
      bugs: docs.map((d) => formatBug(d, false)),
      stats: {
        total: totalAll,
        open: openCount,
        inProgress: inProgressCount,
        resolved: resolvedCount,
      },
      filteredTotal,
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(filteredTotal / limit)),
      isSuperAdmin: Boolean(req.user?.isSuperAdmin),
    });
  } catch (err) {
    return res.status(500).json({ error: "Failed to load bug reports: " + err.message });
  }
});

// GET /api/bugs/:id/attachments/:index - Retrieve a specific uploaded image from MongoDB on demand
router.get("/:id/attachments/:index", async (req, res) => {
  if (!requireDb(res)) return;

  const { id } = req.params;
  const idx = parseInt(req.params.index, 10);
  if (!mongoose.Types.ObjectId.isValid(id)) {
    return res.status(400).json({ error: "Invalid bug ID." });
  }
  if (isNaN(idx) || idx < 0) {
    return res.status(400).json({ error: "Invalid attachment index." });
  }

  try {
    const bug = await BugReport.findById(id).select("bugKey attachments").lean();
    if (!bug) {
      return res.status(404).json({ error: "Bug report not found." });
    }
    const att = Array.isArray(bug.attachments) ? bug.attachments[idx] : null;
    if (!att || !att.dataUrl) {
      return res.status(404).json({ error: "Attachment not found." });
    }

    return res.json({
      bugKey: bug.bugKey,
      index: idx,
      name: att.name || `screenshot-${idx + 1}.png`,
      mimeType: att.mimeType || "image/png",
      sizeBytes: att.sizeBytes || 0,
      dataUrl: att.dataUrl,
    });
  } catch (err) {
    return res.status(500).json({ error: "Failed to retrieve attachment: " + err.message });
  }
});

// POST /api/bugs - Submit a new bug report (any authenticated user)
router.post("/", async (req, res) => {
  if (!requireDb(res)) return;

  try {
    const title = String(req.body?.title || "").trim();
    const description = String(req.body?.description || "").trim();
    const categoryRaw = String(req.body?.category || "OTHER").toUpperCase();
    const severityRaw = String(req.body?.severity || "MEDIUM").toUpperCase();
    const endpoint = String(req.body?.endpoint || "").trim().slice(0, 300);
    const expectedBehavior = String(req.body?.expectedBehavior || "").trim().slice(0, 2000);
    const actualBehavior = String(req.body?.actualBehavior || "").trim().slice(0, 2000);

    if (!title || title.length < 3) {
      return res.status(400).json({ error: "Bug title is required (at least 3 characters)." });
    }
    if (!description || description.length < 5) {
      return res.status(400).json({ error: "Detailed description / steps to reproduce is required." });
    }

    const category = VALID_CATEGORIES.has(categoryRaw) ? categoryRaw : "OTHER";
    const severity = VALID_SEVERITIES.has(severityRaw) ? severityRaw : "MEDIUM";

    // Validate optional image attachments (max 2 images, <= 2MB each)
    const rawAttachments = Array.isArray(req.body?.attachments) ? req.body.attachments : [];
    if (rawAttachments.length > 2) {
      return res.status(400).json({ error: "You can attach at most 2 images per bug report." });
    }
    const attachments = [];
    for (const item of rawAttachments) {
      const dataUrl = String(item?.dataUrl || "").trim();
      if (!/^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/i.test(dataUrl)) {
        return res.status(400).json({ error: "Invalid image attachment format. Only PNG, JPG, WEBP, or GIF images are allowed." });
      }
      if (dataUrl.length > 2.8 * 1024 * 1024) {
        return res.status(400).json({ error: `Image "${item?.name || "screenshot"}" exceeds the 2 MB per-image limit.` });
      }
      const mimeMatch = dataUrl.match(/^data:(image\/[a-z0-9+.-]+);base64,/i);
      attachments.push({
        name: String(item?.name || "screenshot.png").trim().slice(0, 180),
        mimeType: mimeMatch ? mimeMatch[1].toLowerCase() : "image/png",
        dataUrl,
        sizeBytes: Math.round((dataUrl.length * 3) / 4),
      });
    }

    const bugKey = await generateNextBugKey();

    const doc = await BugReport.create({
      bugKey,
      title: title.slice(0, 200),
      category,
      severity,
      status: "OPEN",
      endpoint,
      description: description.slice(0, 4000),
      expectedBehavior,
      actualBehavior,
      attachments,
      reportedByUserId: req.user?.id || "SUPER_ADMIN",
      reportedByUsername: req.user?.username || "unknown",
      reportedByName: req.user?.displayName || req.user?.username || "Unknown",
    });

    return res.status(201).json({
      ok: true,
      message: `Issue ${doc.bugKey} reported successfully.`,
      bug: formatBug(doc),
    });
  } catch (err) {
    return res.status(500).json({ error: "Failed to create bug report: " + err.message });
  }
});

// PATCH /api/bugs/:id/status - Update status / resolve bug (SUPER ADMIN ONLY; locked once RESOLVED)
router.patch("/:id/status", async (req, res) => {
  if (!requireDb(res)) return;

  if (!req.user?.isSuperAdmin) {
    return res.status(403).json({
      error: "Only Super Admin can update or resolve reported bugs.",
    });
  }

  const { id } = req.params;
  if (!mongoose.Types.ObjectId.isValid(id)) {
    return res.status(400).json({ error: "Invalid bug ID." });
  }

  try {
    const bug = await BugReport.findById(id);
    if (!bug) {
      return res.status(404).json({ error: "Bug report not found." });
    }

    if (bug.status === "RESOLVED") {
      return res.status(409).json({
        error: `Issue ${bug.bugKey} is already RESOLVED and locked from further edits.`,
      });
    }

    const nextStatus = String(req.body?.status || "").toUpperCase();
    const resolutionNotes = String(req.body?.resolutionNotes || "").trim().slice(0, 2000);

    if (!VALID_STATUSES.has(nextStatus)) {
      return res.status(400).json({ error: "Invalid status. Must be OPEN, IN_PROGRESS, or RESOLVED." });
    }

    if (nextStatus === "RESOLVED" && !resolutionNotes) {
      return res.status(400).json({
        error: "Please provide resolution notes before marking an issue as RESOLVED.",
      });
    }

    bug.status = nextStatus;
    if (resolutionNotes) {
      bug.resolutionNotes = resolutionNotes;
    }
    if (nextStatus === "RESOLVED") {
      bug.resolvedBy = req.user.displayName || req.user.username || "Super Admin";
      bug.resolvedAt = new Date();
    }

    await bug.save();

    return res.json({
      ok: true,
      message:
        nextStatus === "RESOLVED"
          ? `Issue ${bug.bugKey} marked as RESOLVED.`
          : `Issue ${bug.bugKey} status updated to ${nextStatus}.`,
      bug: formatBug(bug),
    });
  } catch (err) {
    return res.status(500).json({ error: "Failed to update bug status: " + err.message });
  }
});

// DELETE /api/bugs/:id - Delete a bug report (SUPER ADMIN ONLY + Super Admin password required)
router.delete("/:id", async (req, res) => {
  if (!requireDb(res)) return;

  if (!req.user?.isSuperAdmin) {
    return res.status(403).json({
      error: "Only Super Admin can delete bug reports.",
    });
  }

  const password = req.body?.password;
  if (!password || !verifyPassword(password)) {
    return res.status(403).json({
      error: "Invalid Super Admin password. Deletion denied.",
    });
  }

  const { id } = req.params;
  if (!mongoose.Types.ObjectId.isValid(id)) {
    return res.status(400).json({ error: "Invalid bug ID." });
  }

  try {
    const deleted = await BugReport.findByIdAndDelete(id).lean();
    if (!deleted) {
      return res.status(404).json({ error: "Bug report not found." });
    }

    return res.json({
      ok: true,
      message: `Issue ${deleted.bugKey} permanently deleted.`,
      deletedId: id,
    });
  } catch (err) {
    return res.status(500).json({ error: "Failed to delete bug report: " + err.message });
  }
});

module.exports = router;
