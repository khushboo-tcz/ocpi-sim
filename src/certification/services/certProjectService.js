const crypto = require("node:crypto");
const mongoose = require("mongoose");
const CertProject = require("../models/CertProject");
const { encryptSecret, safeDecryptSecret } = require("../utils/cryptoUtil");
const { maskTokenPreview, sanitizeProjectAuthForClient } = require("../utils/maskingUtil");
const { hasPermission } = require("./certAuthService");

function isValidHttpUrl(value) {
  if (!value || typeof value !== "string") return false;
  try {
    const u = new URL(value.trim());
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

async function generateAssessmentId() {
  const year = new Date().getFullYear();
  const prefix = `CERT-${year}-`;
  const count = await CertProject.countDocuments({
    assessmentId: { $regex: `^${prefix}` },
  });
  let seq = count + 1;
  while (seq < count + 50) {
    const candidate = `${prefix}${String(seq).padStart(4, "0")}`;
    const exists = await CertProject.exists({ assessmentId: candidate });
    if (!exists) return candidate;
    seq += 1;
  }
  return `${prefix}${crypto.randomBytes(3).toString("hex").toUpperCase()}`;
}

function sanitizeProjectForResponse(doc) {
  if (!doc) return null;
  const obj = doc.toObject ? doc.toObject() : { ...doc };
  if (obj.ocpiConfig?.authConfig) {
    obj.ocpiConfig = {
      ...obj.ocpiConfig,
      authConfig: sanitizeProjectAuthForClient(obj.ocpiConfig.authConfig),
    };
  }
  return obj;
}

function buildEncryptedAuthPatch(input = {}, existing = {}) {
  const auth = {
    authScheme: input.authScheme || existing.authScheme || "Token",
    tokenHeaderEncoding: input.tokenHeaderEncoding || existing.tokenHeaderEncoding || "BASE64",
    tokenAEncrypted: existing.tokenAEncrypted || null,
    tokenAPreview: existing.tokenAPreview || null,
    tokenBEncrypted: existing.tokenBEncrypted || null,
    tokenBPreview: existing.tokenBPreview || null,
    tokenCEncrypted: existing.tokenCEncrypted || null,
    tokenCPreview: existing.tokenCPreview || null,
    customHeaderName: input.customHeaderName !== undefined ? String(input.customHeaderName).trim() : (existing.customHeaderName || ""),
    customHeaderValueEncrypted: existing.customHeaderValueEncrypted || null,
  };

  if (typeof input.tokenA === "string" && input.tokenA.trim()) {
    auth.tokenAEncrypted = encryptSecret(input.tokenA.trim());
    auth.tokenAPreview = maskTokenPreview(input.tokenA.trim());
  }
  if (typeof input.tokenB === "string" && input.tokenB.trim()) {
    auth.tokenBEncrypted = encryptSecret(input.tokenB.trim());
    auth.tokenBPreview = maskTokenPreview(input.tokenB.trim());
  }
  if (typeof input.tokenC === "string" && input.tokenC.trim()) {
    auth.tokenCEncrypted = encryptSecret(input.tokenC.trim());
    auth.tokenCPreview = maskTokenPreview(input.tokenC.trim());
  }
  if (typeof input.customHeaderValue === "string" && input.customHeaderValue.trim()) {
    auth.customHeaderValueEncrypted = encryptSecret(input.customHeaderValue.trim());
  }

  return auth;
}

/**
 * Resolve decrypted credentials ONLY inside backend execution/connectivity engine.
 */
function getDecryptedAuthForExecution(projectDoc) {
  const auth = projectDoc?.ocpiConfig?.authConfig || {};
  const tokenA = safeDecryptSecret(auth.tokenAEncrypted);
  const tokenB = safeDecryptSecret(auth.tokenBEncrypted);
  const tokenC = safeDecryptSecret(auth.tokenCEncrypted);
  const customHeaderValue = safeDecryptSecret(auth.customHeaderValueEncrypted);
  const activeToken = tokenC || tokenA || "";
  return {
    authScheme: auth.authScheme || "Token",
    tokenHeaderEncoding: auth.tokenHeaderEncoding || "BASE64",
    tokenA,
    tokenB,
    tokenC,
    activeToken,
    customHeaderName: auth.customHeaderName || "",
    customHeaderValue,
  };
}

function canUserAccessProject(user, project) {
  if (!user || !project) return false;
  if (hasPermission(user, "projects:view_all")) return true;
  const assigned = Array.isArray(project.assignedEngineerIds)
    ? project.assignedEngineerIds.map(String)
    : [];
  return assigned.includes(String(user.id)) || String(project.createdBy) === String(user.id);
}

async function listProjectsForUser(user, filters = {}) {
  const query = {};
  if (!hasPermission(user, "projects:view_all")) {
    query.$or = [
      { assignedEngineerIds: String(user.id) },
      { createdBy: String(user.id) },
    ];
  }
  if (filters.role) query["ocpiConfig.role"] = String(filters.role).toUpperCase();
  if (filters.status) query.status = String(filters.status).toUpperCase();
  if (filters.environment) query["ocpiConfig.environment"] = String(filters.environment).toUpperCase();
  if (filters.search) {
    const rx = new RegExp(String(filters.search).trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
    query.$and = [
      {
        $or: [
          { assessmentId: rx },
          { "clientInfo.companyName": rx },
          { "clientInfo.assessmentName": rx },
          { "ocpiConfig.partyId": rx },
        ],
      },
    ];
  }

  const docs = await CertProject.find(query).sort({ updatedAt: -1 }).lean();
  return docs.map(sanitizeProjectForResponse);
}

async function getProjectDocForUser(id, user) {
  if (!mongoose.isValidObjectId(id)) return null;
  const doc = await CertProject.findById(id);
  if (!doc) return null;
  if (!canUserAccessProject(user, doc)) return null;
  return doc;
}

async function createProject(payload = {}, user) {
  const ci = payload.clientInfo || {};
  const oc = payload.ocpiConfig || {};

  if (!ci.companyName || !String(ci.companyName).trim()) {
    throw new Error("Company name is required.");
  }
  if (!ci.assessmentName || !String(ci.assessmentName).trim()) {
    throw new Error("Assessment name is required.");
  }
  if (!oc.baseUrl || !isValidHttpUrl(oc.baseUrl)) {
    throw new Error("A valid http(s) Base URL is required.");
  }
  const versionsUrl = (oc.versionsUrl || `${oc.baseUrl.replace(/\/+$/, "")}/versions`).trim();
  if (!isValidHttpUrl(versionsUrl)) {
    throw new Error("A valid http(s) Versions URL is required.");
  }
  if (oc.credentialsUrl && !isValidHttpUrl(oc.credentialsUrl)) {
    throw new Error("Credentials URL must be a valid http(s) URL.");
  }
  if (oc.callbackBaseUrl && !isValidHttpUrl(oc.callbackBaseUrl)) {
    throw new Error("Callback Base URL must be a valid http(s) URL.");
  }

  const assessmentId = await generateAssessmentId();
  const role = ["CPO", "EMSP", "HUB"].includes(String(oc.role || "CPO").toUpperCase())
    ? String(oc.role || "CPO").toUpperCase()
    : "CPO";

  const assigned = Array.isArray(payload.assignedEngineerIds)
    ? payload.assignedEngineerIds.map(String)
    : [];
  if (user?.id && !assigned.includes(String(user.id)) && user.role === "CERT_ENGINEER") {
    assigned.push(String(user.id));
  }

  const doc = await CertProject.create({
    assessmentId,
    clientInfo: {
      companyName: String(ci.companyName).trim(),
      clientIdentifier: String(ci.clientIdentifier || "").trim(),
      contactName: String(ci.contactName || "").trim(),
      contactEmail: String(ci.contactEmail || "").trim().toLowerCase(),
      contactPhone: String(ci.contactPhone || "").trim(),
      assessmentName: String(ci.assessmentName).trim(),
      description: String(ci.description || "").trim(),
    },
    ocpiConfig: {
      role,
      version: String(oc.version || "2.2.1").trim(),
      countryCode: String(oc.countryCode || "IN").trim().toUpperCase(),
      partyId: String(oc.partyId || "CLT").trim().toUpperCase(),
      baseUrl: oc.baseUrl.trim().replace(/\/+$/, ""),
      versionsUrl,
      credentialsUrl: oc.credentialsUrl ? oc.credentialsUrl.trim() : "",
      environment: oc.environment === "PRODUCTION" ? "PRODUCTION" : "UAT",
      authConfig: buildEncryptedAuthPatch(oc.authConfig || {}, {}),
      callbackBaseUrl: oc.callbackBaseUrl ? oc.callbackBaseUrl.trim().replace(/\/+$/, "") : "",
      callbackRunToken: crypto.randomBytes(12).toString("hex"),
      enabledModules:
        Array.isArray(oc.enabledModules) && oc.enabledModules.length
          ? oc.enabledModules
          : undefined,
      includeE2EFlows: oc.includeE2EFlows !== false,
      allowDestructiveWrites: Boolean(oc.allowDestructiveWrites),
    },
    catalogueVersion: payload.catalogueVersion || "1.0.0",
    targetCertificationLevel: ["LEVEL_1", "LEVEL_2", "LEVEL_3"].includes(payload.targetCertificationLevel)
      ? payload.targetCertificationLevel
      : "LEVEL_1",
    assignedEngineerIds: assigned,
    status: "DRAFT",
    dates: {
      startDate: payload.dates?.startDate ? new Date(payload.dates.startDate) : new Date(),
      deadline: payload.dates?.deadline ? new Date(payload.dates.deadline) : null,
      completedAt: null,
    },
    remarks: String(payload.remarks || "").trim(),
    createdBy: user?.id || "SUPER_ADMIN",
    updatedBy: user?.id || "SUPER_ADMIN",
  });

  return sanitizeProjectForResponse(doc);
}

async function updateProject(doc, payload = {}, user) {
  if (payload.clientInfo) {
    const ci = payload.clientInfo;
    if (ci.companyName !== undefined) doc.clientInfo.companyName = String(ci.companyName).trim();
    if (ci.clientIdentifier !== undefined) doc.clientInfo.clientIdentifier = String(ci.clientIdentifier).trim();
    if (ci.contactName !== undefined) doc.clientInfo.contactName = String(ci.contactName).trim();
    if (ci.contactEmail !== undefined) doc.clientInfo.contactEmail = String(ci.contactEmail).trim().toLowerCase();
    if (ci.contactPhone !== undefined) doc.clientInfo.contactPhone = String(ci.contactPhone).trim();
    if (ci.assessmentName !== undefined) doc.clientInfo.assessmentName = String(ci.assessmentName).trim();
    if (ci.description !== undefined) doc.clientInfo.description = String(ci.description).trim();
  }

  if (payload.ocpiConfig) {
    const oc = payload.ocpiConfig;
    if (oc.role && ["CPO", "EMSP", "HUB"].includes(String(oc.role).toUpperCase())) {
      doc.ocpiConfig.role = String(oc.role).toUpperCase();
    }
    if (oc.version) doc.ocpiConfig.version = String(oc.version).trim();
    if (oc.countryCode) doc.ocpiConfig.countryCode = String(oc.countryCode).trim().toUpperCase();
    if (oc.partyId) doc.ocpiConfig.partyId = String(oc.partyId).trim().toUpperCase();
    if (oc.baseUrl) {
      if (!isValidHttpUrl(oc.baseUrl)) throw new Error("Invalid Base URL.");
      doc.ocpiConfig.baseUrl = oc.baseUrl.trim().replace(/\/+$/, "");
    }
    if (oc.versionsUrl) {
      if (!isValidHttpUrl(oc.versionsUrl)) throw new Error("Invalid Versions URL.");
      doc.ocpiConfig.versionsUrl = oc.versionsUrl.trim();
    }
    if (oc.credentialsUrl !== undefined) {
      if (oc.credentialsUrl && !isValidHttpUrl(oc.credentialsUrl)) throw new Error("Invalid Credentials URL.");
      doc.ocpiConfig.credentialsUrl = oc.credentialsUrl ? oc.credentialsUrl.trim() : "";
    }
    if (oc.callbackBaseUrl !== undefined) {
      if (oc.callbackBaseUrl && !isValidHttpUrl(oc.callbackBaseUrl)) throw new Error("Invalid Callback Base URL.");
      doc.ocpiConfig.callbackBaseUrl = oc.callbackBaseUrl ? oc.callbackBaseUrl.trim().replace(/\/+$/, "") : "";
    }
    if (oc.environment) doc.ocpiConfig.environment = oc.environment === "PRODUCTION" ? "PRODUCTION" : "UAT";
    if (Array.isArray(oc.enabledModules)) doc.ocpiConfig.enabledModules = oc.enabledModules;
    if (oc.includeE2EFlows !== undefined) doc.ocpiConfig.includeE2EFlows = Boolean(oc.includeE2EFlows);
    if (oc.allowDestructiveWrites !== undefined) doc.ocpiConfig.allowDestructiveWrites = Boolean(oc.allowDestructiveWrites);
    if (oc.authConfig) {
      doc.ocpiConfig.authConfig = buildEncryptedAuthPatch(oc.authConfig, doc.ocpiConfig.authConfig || {});
    }
  }

  if (Array.isArray(payload.assignedEngineerIds)) {
    doc.assignedEngineerIds = payload.assignedEngineerIds.map(String);
  }
  if (payload.status) doc.status = payload.status;
  if (["LEVEL_1", "LEVEL_2", "LEVEL_3"].includes(payload.targetCertificationLevel)) {
    doc.targetCertificationLevel = payload.targetCertificationLevel;
  }
  if (payload.remarks !== undefined) doc.remarks = String(payload.remarks).trim();
  if (payload.dates) {
    if (payload.dates.startDate) doc.dates.startDate = new Date(payload.dates.startDate);
    if (payload.dates.deadline !== undefined) {
      doc.dates.deadline = payload.dates.deadline ? new Date(payload.dates.deadline) : null;
    }
  }

  doc.updatedBy = user?.id || "SUPER_ADMIN";
  await doc.save();
  return sanitizeProjectForResponse(doc);
}

module.exports = {
  isValidHttpUrl,
  sanitizeProjectForResponse,
  getDecryptedAuthForExecution,
  canUserAccessProject,
  listProjectsForUser,
  getProjectDocForUser,
  createProject,
  updateProject,
};
