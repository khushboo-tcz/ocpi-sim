const crypto = require("node:crypto");
const mongoose = require("mongoose");
const { getConnectionStatus } = require("../../db/connection");
const {
  AUTH_CREDENTIALS,
  hashPassword,
  verifyPasswordHash,
  timingSafeCompare,
  verifyPassword,
} = require("../../services/authService");
const CertUser = require("../models/CertUser");

const CERT_COOKIE_NAME = "ocpi_cert_session";
const CERT_SESSION_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const CERT_SUPER_ADMIN_ID = "CERT_SUPER_ADMIN";

const ROLE_PERMISSIONS = {
  SUPER_ADMIN: [
    "users:manage",
    "config:manage",
    "catalogue:manage",
    "projects:view_all",
    "projects:create",
    "projects:edit",
    "projects:delete",
    "projects:assign",
    "connectivity:run",
    "tests:execute",
    "issues:manage",
    "reports:generate",
    "reports:approve",
    "reports:view",
    "audit:view",
  ],
  CERT_ADMIN: [
    "catalogue:manage",
    "projects:view_all",
    "projects:create",
    "projects:edit",
    "projects:assign",
    "connectivity:run",
    "tests:execute",
    "issues:manage",
    "reports:generate",
    "reports:approve",
    "reports:view",
    "audit:view",
  ],
  CERT_ENGINEER: [
    "projects:view_assigned",
    "projects:create",
    "projects:edit_assigned",
    "connectivity:run",
    "tests:execute",
    "issues:manage",
    "reports:generate",
    "reports:view",
  ],
  AUDITOR: [
    "projects:view_all",
    "reports:view",
    "audit:view",
  ],
};

let cachedDevSecret = null;
function getSessionSecret() {
  if (process.env.CERT_SESSION_SECRET && process.env.CERT_SESSION_SECRET.trim()) {
    return process.env.CERT_SESSION_SECRET.trim();
  }
  if (!cachedDevSecret) {
    cachedDevSecret = crypto
      .createHash("sha256")
      .update("ocpi-cert-platform-session-secret-v1:" + (process.env.MONGODB_URI || "local"))
      .digest("hex");
  }
  return cachedDevSecret;
}

function getPermissionsForRole(role) {
  return [...(ROLE_PERMISSIONS[role] || [])];
}

function hasPermission(user, perm) {
  if (!user) return false;
  if (user.role === "SUPER_ADMIN") return true;
  return Array.isArray(user.permissions) && user.permissions.includes(perm);
}

function buildSuperAdminCertUser() {
  return {
    id: CERT_SUPER_ADMIN_ID,
    username: AUTH_CREDENTIALS.username,
    email: process.env.CERT_ADMIN_EMAIL || "",
    displayName: "Super Admin",
    role: "SUPER_ADMIN",
    isSuperAdmin: true,
    isActive: true,
    permissions: getPermissionsForRole("SUPER_ADMIN"),
  };
}

function formatCertUser(doc) {
  return {
    id: String(doc._id),
    username: doc.username,
    email: doc.email || "",
    displayName: doc.displayName || doc.username,
    role: doc.role,
    isSuperAdmin: doc.role === "SUPER_ADMIN",
    isActive: Boolean(doc.isActive),
    permissions: getPermissionsForRole(doc.role),
    lastLoginAt: doc.lastLoginAt || null,
    createdAt: doc.createdAt || null,
    updatedAt: doc.updatedAt || null,
  };
}

async function authenticateCertUser(username, password) {
  if (!username || !password) {
    return { ok: false, error: "Username and password are required." };
  }

  const trimmedUser = String(username).trim();
  const rawPass = String(password);

  // 1. Existing Super Admin can access Certification Tool with the same Super Admin password
  //    Accepts configured CERT_ADMIN_USERNAME or existing Super Admin username
  const envCertAdmin = (process.env.CERT_ADMIN_USERNAME || "").trim();
  const isSuperAdminUsername =
    timingSafeCompare(trimmedUser, AUTH_CREDENTIALS.username) ||
    (envCertAdmin && timingSafeCompare(trimmedUser, envCertAdmin));

  if (isSuperAdminUsername && verifyPassword(rawPass)) {
    return { ok: true, user: buildSuperAdminCertUser() };
  }

  // 2. Otherwise authenticate strictly against ocpi_certification_users
  if (getConnectionStatus() !== "CONNECTED") {
    return { ok: false, error: "Invalid username or password." };
  }

  const normalized = trimmedUser.toLowerCase();
  const doc = await CertUser.findOne({ username: normalized });
  if (!doc) {
    return { ok: false, error: "Invalid username or password." };
  }
  if (!doc.isActive) {
    return {
      ok: false,
      error: "Your certification account is deactivated. Contact the administrator.",
    };
  }
  if (!verifyPasswordHash(rawPass, doc.passwordHash)) {
    return { ok: false, error: "Invalid username or password." };
  }

  doc.lastLoginAt = new Date();
  await doc.save();

  return { ok: true, user: formatCertUser(doc) };
}

function createCertSessionToken(user) {
  const payload = {
    scope: "OCPI_CERTIFICATION",
    id: user.id,
    username: user.username,
    role: user.role,
    iat: Date.now(),
    exp: Date.now() + CERT_SESSION_MAX_AGE_MS,
  };
  const encodedPayload = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const signature = crypto
    .createHmac("sha256", getSessionSecret())
    .update(encodedPayload)
    .digest("base64url");
  return `${encodedPayload}.${signature}`;
}

function verifyCertSessionToken(token) {
  if (!token || typeof token !== "string" || !token.includes(".")) return null;
  const [encodedPayload, signature] = token.split(".");
  if (!encodedPayload || !signature) return null;

  const expected = crypto
    .createHmac("sha256", getSessionSecret())
    .update(encodedPayload)
    .digest("base64url");
  if (!timingSafeCompare(signature, expected)) return null;

  try {
    const payload = JSON.parse(
      Buffer.from(encodedPayload, "base64url").toString("utf8")
    );
    if (!payload || payload.scope !== "OCPI_CERTIFICATION") return null;
    if (!payload.exp || Date.now() > payload.exp) return null;
    return payload;
  } catch {
    return null;
  }
}

function parseCookies(req) {
  const list = {};
  const header = req.headers?.cookie;
  if (!header) return list;
  header.split(";").forEach((part) => {
    const [name, ...rest] = part.split("=");
    const key = name?.trim();
    if (!key) return;
    list[key] = decodeURIComponent(rest.join("=").trim());
  });
  return list;
}

function getCertSessionFromRequest(req) {
  const cookies = parseCookies(req);
  if (cookies[CERT_COOKIE_NAME]) {
    const s = verifyCertSessionToken(cookies[CERT_COOKIE_NAME]);
    if (s) return s;
  }
  const auth = req.headers?.authorization || req.headers?.Authorization;
  if (typeof auth === "string" && auth.toLowerCase().startsWith("bearer ")) {
    const s = verifyCertSessionToken(auth.slice(7).trim());
    if (s) return s;
  }
  return null;
}

async function resolveCertUser(req) {
  const session = getCertSessionFromRequest(req);
  if (!session) return null;

  if (session.id === CERT_SUPER_ADMIN_ID && session.role === "SUPER_ADMIN") {
    return buildSuperAdminCertUser();
  }

  if (
    session.id &&
    mongoose.isValidObjectId(session.id) &&
    getConnectionStatus() === "CONNECTED"
  ) {
    const doc = await CertUser.findById(session.id).lean();
    if (!doc || !doc.isActive) return null;
    return formatCertUser(doc);
  }
  return null;
}

function setCertSessionCookie(res, token) {
  const maxAgeSec = Math.floor(CERT_SESSION_MAX_AGE_MS / 1000);
  const secureFlag = process.env.NODE_ENV === "production" ? "; Secure" : "";
  res.setHeader(
    "Set-Cookie",
    `${CERT_COOKIE_NAME}=${encodeURIComponent(token)}; Path=/; Max-Age=${maxAgeSec}; HttpOnly; SameSite=Lax${secureFlag}`
  );
}

function clearCertSessionCookie(res) {
  res.setHeader(
    "Set-Cookie",
    `${CERT_COOKIE_NAME}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax; Expires=Thu, 01 Jan 1970 00:00:00 GMT`
  );
}

module.exports = {
  CERT_COOKIE_NAME,
  CERT_SUPER_ADMIN_ID,
  ROLE_PERMISSIONS,
  hashPassword,
  getPermissionsForRole,
  hasPermission,
  authenticateCertUser,
  createCertSessionToken,
  verifyCertSessionToken,
  resolveCertUser,
  setCertSessionCookie,
  clearCertSessionCookie,
  formatCertUser,
};
