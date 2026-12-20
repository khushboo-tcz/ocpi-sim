const CertAuditLog = require("../models/CertAuditLog");
const { getConnectionStatus } = require("../../db/connection");
const { maskObject } = require("../utils/maskingUtil");

function extractIp(req) {
  if (!req) return "";
  const fwd = req.headers?.["x-forwarded-for"];
  if (typeof fwd === "string" && fwd.trim()) {
    return fwd.split(",")[0].trim();
  }
  return req.ip || req.socket?.remoteAddress || "";
}

async function recordCertAudit({
  user = null,
  userId = null,
  username = null,
  displayName = null,
  role = null,
  projectId = null,
  category = "PROJECT",
  action,
  summary,
  targetType = "",
  targetId = "",
  metadata = {},
  req = null,
  success = true,
}) {
  if (getConnectionStatus() !== "CONNECTED") return null;
  try {
    return await CertAuditLog.create({
      userId: user?.id || userId || "SYSTEM",
      username: user?.username || username || "system",
      displayName: user?.displayName || displayName || user?.username || username || "",
      role: user?.role || role || "SYSTEM",
      projectId: projectId || null,
      category,
      action,
      summary,
      targetType,
      targetId: targetId ? String(targetId) : "",
      metadata: maskObject(metadata || {}),
      ipAddress: extractIp(req),
      success: Boolean(success),
    });
  } catch (err) {
    console.warn("[Certification][Audit] Failed to record audit log:", err.message);
    return null;
  }
}

async function listCertAuditLogs({ projectId, category, action, userId, limit = 100, skip = 0 } = {}) {
  const filter = {};
  if (projectId) filter.projectId = projectId;
  if (category) filter.category = category;
  if (action) filter.action = action;
  if (userId) filter.userId = userId;

  const safeLimit = Math.min(Math.max(Number(limit) || 100, 1), 500);
  const safeSkip = Math.max(Number(skip) || 0, 0);

  const [items, total] = await Promise.all([
    CertAuditLog.find(filter).sort({ createdAt: -1 }).skip(safeSkip).limit(safeLimit).lean(),
    CertAuditLog.countDocuments(filter),
  ]);

  return { items, total, limit: safeLimit, skip: safeSkip };
}

module.exports = {
  recordCertAudit,
  listCertAuditLogs,
};
