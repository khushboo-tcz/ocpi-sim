const crypto = require("node:crypto");
const mongoose = require("mongoose");
const User = require("../models/User");
const { getConnectionStatus } = require("../db/connection");

/**
 * Hardcoded Super Admin credentials for OCPI Simulator access.
 * User ID: ocpi-sim-2027
 * Password: admin@0cp12027
 */
const AUTH_CREDENTIALS = {
  username: "ocpi-sim-2027",
  password: "admin@0cp12027",
  altPassword: "admin@0cp!2027",
};

const SUPER_ADMIN_ID = "SUPER_ADMIN";
const ALL_PAGES = ["handshakes", "cpo", "cpo-locations", "emsp", "logs", "validator", "docs"];

const PAGE_TO_URL = {
  handshakes: "/",
  cpo: "/cpo",
  "cpo-locations": "/cpo-locations",
  emsp: "/emsp",
  logs: "/logs",
  validator: "/validator",
  docs: "/docs",
};

const SESSION_SECRET = "ocpi-sim-2027-session-secret-key-v1";
const COOKIE_NAME = "ocpi_sim_session";
const SESSION_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

/**
 * Compare strings using timing-safe buffer comparison to prevent timing attacks.
 */
function timingSafeCompare(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const aBuf = Buffer.from(a);
  const bBuf = Buffer.from(b);
  if (aBuf.length !== bBuf.length) return false;
  return crypto.timingSafeEqual(aBuf, bBuf);
}

/**
 * Hash a plaintext password with a random salt using scrypt.
 */
function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(String(password), salt, 64).toString("hex");
  return `scrypt:${salt}:${derived}`;
}

/**
 * Verify a plaintext password against a stored scrypt hash.
 */
function verifyPasswordHash(password, storedHash) {
  if (!password || !storedHash || typeof storedHash !== "string") return false;
  const parts = storedHash.split(":");
  if (parts.length !== 3 || parts[0] !== "scrypt") return false;
  const [, salt, hashHex] = parts;
  try {
    const derived = crypto.scryptSync(String(password), salt, 64).toString("hex");
    return timingSafeCompare(derived, hashHex);
  } catch {
    return false;
  }
}

/**
 * Validate credentials against hardcoded Super Admin credentials.
 */
function validateCredentials(username, password) {
  if (!username || !password) return false;
  const trimmedUser = String(username).trim();
  const rawPass = String(password);
  const userValid = timingSafeCompare(trimmedUser, AUTH_CREDENTIALS.username);
  const passValid =
    timingSafeCompare(rawPass, AUTH_CREDENTIALS.password) ||
    timingSafeCompare(rawPass, AUTH_CREDENTIALS.altPassword);
  return userValid && passValid;
}

/**
 * Validate password against hardcoded Super Admin passwords (used for factory reset confirmation).
 */
function verifyPassword(password) {
  if (!password) return false;
  const rawPass = String(password);
  return (
    timingSafeCompare(rawPass, AUTH_CREDENTIALS.password) ||
    timingSafeCompare(rawPass, AUTH_CREDENTIALS.altPassword)
  );
}

function buildSuperAdminUser() {
  return {
    id: SUPER_ADMIN_ID,
    username: AUTH_CREDENTIALS.username,
    displayName: "Super Admin",
    role: "SUPER_ADMIN",
    isSuperAdmin: true,
    isActive: true,
    allowedPages: [...ALL_PAGES],
    limits: {
      maxHandshakes: null,
      maxCpoLocations: null,
      maxActionsPerDay: null,
    },
    permissions: {
      canCreateHandshake: true,
      canDeleteHandshake: true,
      canCreateLocation: true,
      canDeleteLocation: true,
      canPushLocations: true,
      canPullEmspData: true,
      canRunCommands: true,
    },
    actionStats: { date: "", count: 0 },
  };
}

function formatDbUser(doc) {
  const today = new Date().toISOString().slice(0, 10);
  const actionsToday = doc.actionStats?.date === today ? (doc.actionStats?.count || 0) : 0;
  return {
    id: String(doc._id),
    username: doc.username,
    displayName: doc.displayName || doc.username,
    role: "USER",
    isSuperAdmin: false,
    isActive: Boolean(doc.isActive),
    allowedPages: Array.isArray(doc.allowedPages) ? doc.allowedPages : [],
    limits: {
      maxHandshakes: doc.limits?.maxHandshakes ?? 2,
      maxCpoLocations: doc.limits?.maxCpoLocations ?? 5,
      maxActionsPerDay: doc.limits?.maxActionsPerDay ?? 100,
    },
    permissions: {
      canCreateHandshake: doc.permissions?.canCreateHandshake !== false,
      canDeleteHandshake: doc.permissions?.canDeleteHandshake === true,
      canCreateLocation: doc.permissions?.canCreateLocation !== false,
      canDeleteLocation: doc.permissions?.canDeleteLocation === true,
      canPushLocations: doc.permissions?.canPushLocations !== false,
      canPullEmspData: doc.permissions?.canPullEmspData !== false,
      canRunCommands: doc.permissions?.canRunCommands !== false,
    },
    actionStats: {
      date: today,
      count: actionsToday,
    },
  };
}

/**
 * Authenticate a user:
 * 1. Check hardcoded Super Admin credentials.
 * 2. Otherwise look up in MongoDB User collection and verify scrypt password hash & active status.
 */
async function authenticateUser(username, password) {
  if (!username || !password) return { ok: false, error: "User ID and password are required." };

  if (validateCredentials(username, password)) {
    return { ok: true, user: buildSuperAdminUser() };
  }

  if (getConnectionStatus() !== "CONNECTED") {
    return { ok: false, error: "Invalid User ID or Password." };
  }

  const normalized = String(username).trim().toLowerCase();
  const doc = await User.findOne({ username: normalized });
  if (!doc) {
    return { ok: false, error: "Invalid User ID or Password." };
  }
  if (!doc.isActive) {
    return { ok: false, error: "Your account has been deactivated. Contact the administrator." };
  }
  if (!verifyPasswordHash(password, doc.passwordHash)) {
    return { ok: false, error: "Invalid User ID or Password." };
  }

  doc.lastLoginAt = new Date();
  await doc.save();

  return { ok: true, user: formatDbUser(doc) };
}

/**
 * Create a cryptographically signed HMAC-SHA256 session token.
 */
function createSessionToken(userOrUsername) {
  const isObj = userOrUsername && typeof userOrUsername === "object";
  const payload = {
    id: isObj ? userOrUsername.id : SUPER_ADMIN_ID,
    username: isObj ? userOrUsername.username : String(userOrUsername),
    role: isObj ? userOrUsername.role : "SUPER_ADMIN",
    iat: Date.now(),
    exp: Date.now() + SESSION_MAX_AGE_MS,
  };
  const encodedPayload = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const signature = crypto
    .createHmac("sha256", SESSION_SECRET)
    .update(encodedPayload)
    .digest("base64url");
  return `${encodedPayload}.${signature}`;
}

/**
 * Verify and decode the session token.
 */
function verifySessionToken(token) {
  if (!token || typeof token !== "string" || !token.includes(".")) {
    return null;
  }
  const [encodedPayload, signature] = token.split(".");
  if (!encodedPayload || !signature) {
    return null;
  }

  const expectedSignature = crypto
    .createHmac("sha256", SESSION_SECRET)
    .update(encodedPayload)
    .digest("base64url");

  if (!timingSafeCompare(signature, expectedSignature)) {
    return null;
  }

  try {
    const payload = JSON.parse(Buffer.from(encodedPayload, "base64url").toString("utf8"));
    if (!payload || !payload.exp || Date.now() > payload.exp) {
      return null;
    }
    if (!payload.username) {
      return null;
    }
    // Backward compatibility with tokens issued before multi-tenant upgrade
    if (!payload.role && payload.username === AUTH_CREDENTIALS.username) {
      payload.id = SUPER_ADMIN_ID;
      payload.role = "SUPER_ADMIN";
    }
    return payload;
  } catch {
    return null;
  }
}

/**
 * Parse cookies from the incoming HTTP request.
 */
function parseCookies(req) {
  const list = {};
  const cookieHeader = req.headers.cookie;
  if (!cookieHeader) return list;
  cookieHeader.split(";").forEach((cookie) => {
    const [name, ...rest] = cookie.split("=");
    const key = name?.trim();
    if (!key) return;
    const value = rest.join("=").trim();
    list[key] = decodeURIComponent(value);
  });
  return list;
}

/**
 * Extract verified session payload from request (via cookie or Bearer token).
 */
function getSessionFromRequest(req) {
  const cookies = parseCookies(req);
  if (cookies[COOKIE_NAME]) {
    const session = verifySessionToken(cookies[COOKIE_NAME]);
    if (session) return session;
  }

  const authHeader = req.headers.authorization || req.headers.Authorization;
  if (authHeader && typeof authHeader === "string" && authHeader.toLowerCase().startsWith("bearer ")) {
    const token = authHeader.slice(7).trim();
    const session = verifySessionToken(token);
    if (session) return session;
  }

  return null;
}

/**
 * Resolve full live user context (including current allowedPages & limits from DB).
 */
async function resolveSessionUser(req) {
  const session = getSessionFromRequest(req);
  if (!session) return null;

  if (session.role === "SUPER_ADMIN" && session.username === AUTH_CREDENTIALS.username) {
    return buildSuperAdminUser();
  }

  if (session.id && mongoose.isValidObjectId(session.id) && getConnectionStatus() === "CONNECTED") {
    const doc = await User.findById(session.id).lean();
    if (!doc || !doc.isActive) return null;
    return formatDbUser(doc);
  }

  return null;
}

function isAuthenticated(req) {
  return getSessionFromRequest(req) !== null;
}

function getFirstAllowedRoute(user) {
  if (!user) return "/login";
  if (user.isSuperAdmin) return "/";
  for (const page of user.allowedPages || []) {
    if (PAGE_TO_URL[page]) return PAGE_TO_URL[page];
  }
  return null;
}

function setSessionCookie(res, token) {
  const maxAgeSec = Math.floor(SESSION_MAX_AGE_MS / 1000);
  res.setHeader(
    "Set-Cookie",
    `${COOKIE_NAME}=${encodeURIComponent(token)}; Path=/; Max-Age=${maxAgeSec}; HttpOnly; SameSite=Lax`
  );
}

function clearSessionCookie(res) {
  res.setHeader(
    "Set-Cookie",
    `${COOKIE_NAME}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax; Expires=Thu, 01 Jan 1970 00:00:00 GMT`
  );
}

/**
 * Resolve which page permission key a browser path requires.
 */
function getRequiredPageForPath(pathname) {
  const p = String(pathname || "").toLowerCase();
  if (p === "/users" || p === "/users.html" || p === "/activity" || p === "/activity.html" || p === "/assignments" || p === "/assignments.html" || p === "/retention" || p === "/retention.html") return "SUPER_ADMIN_ONLY";
  if (p === "/" || p === "/index.html") return "handshakes";
  if (p === "/cpo" || p === "/cpo.html") return "cpo";
  if (p === "/cpo-locations" || p === "/cpo-locations.html" || p === "/location-builder") return "cpo-locations";
  if (p === "/emsp" || p === "/emsp.html") return "emsp";
  if (p === "/logs" || p === "/logs.html") return "logs";
  if (p === "/validator" || p === "/validator.html") return "validator";
  if (p.startsWith("/docs") || p.startsWith("/api-docs") || p === "/swagger" || p === "/swagger.json") return "docs";
  return null;
}

/**
 * Resolve which page permission(s) an API path requires (any match allows access).
 */
function getRequiredPagesForApi(pathname) {
  const p = String(pathname || "").toLowerCase();
  if (p.startsWith("/api/admin/users") || p.startsWith("/api/admin/retention") || p.startsWith("/api/admin/activity") || p.startsWith("/api/admin/access-requests")) return ["SUPER_ADMIN_ONLY"];
  if (p.startsWith("/api/emsp/")) return ["emsp"];
  if (p.startsWith("/api/cpo/locations")) return ["cpo-locations", "cpo"];
  if (p.startsWith("/api/cpo/") || p.startsWith("/api/simulation/")) return ["cpo", "cpo-locations"];
  if (p.startsWith("/api/logs")) return ["logs"];
  if (p.startsWith("/api/validator")) return ["validator"];
  return null;
}

function sendForbiddenHtml(res, user, pageName) {
  const homeUrl = getFirstAllowedRoute(user);
  return res.status(403).send(`<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8"><title>Access Restricted · ChargeRoam</title>
<style>
  body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; background: #f8fafc; color: #0f172a; display: flex; align-items: center; justify-content: center; min-height: 100vh; margin: 0; }
  .card { background: white; border: 1px solid #e2e8f0; border-radius: 14px; padding: 32px; max-width: 440px; text-align: center; box-shadow: 0 10px 25px rgba(15,23,42,0.06); }
  h1 { margin: 0 0 8px; font-size: 20px; color: #dc2626; }
  p { color: #475569; font-size: 14px; line-height: 1.5; margin: 0 0 20px; }
  a, button { display: inline-block; padding: 10px 18px; border-radius: 8px; text-decoration: none; font-weight: 650; font-size: 13.5px; cursor: pointer; border: none; }
  .primary { background: #2563eb; color: white; }
  .outline { background: white; color: #334155; border: 1px solid #cbd5e1; margin-left: 8px; }
</style>
</head>
<body>
  <div class="card">
    <h1>403 · Page Access Restricted</h1>
    <p>Your account (<strong>${user.username}</strong>) does not have permission to access <code>${pageName}</code>. Contact the Super Admin to enable this page.</p>
    ${homeUrl ? `<a class="primary" href="${homeUrl}">Go to Allowed Page</a>` : ""}
    <button class="outline" onclick="fetch('/api/auth/logout',{method:'POST'}).then(()=>location.href='/login')">Sign Out</button>
  </div>
</body>
</html>`);
}

/**
 * Authentication & Page Access Control middleware.
 */
async function authMiddleware(req, res, next) {
  // 1. Never intercept OCPI protocol endpoints or independent Certification Tool module
  if (
    req.path.startsWith("/ocpi/") ||
    req.path.startsWith("/ocpi-cert/") ||
    req.path.startsWith("/api/certification/") ||
    req.path === "/certification" ||
    req.path.startsWith("/certification/")
  ) {
    return next();
  }

  // 2. Allow auth & public access-request API routes
  if (req.path.startsWith("/api/auth/") || req.path.startsWith("/api/public/")) {
    return next();
  }

  // 2b. Allow public welcome / landing page
  if (req.path === "/welcome" || req.path === "/welcome.html") {
    return next();
  }

  // 3. Allow login page routes
  if (req.path === "/login" || req.path === "/login.html") {
    const existing = await resolveSessionUser(req);
    if (existing) {
      const returnUrl = req.query.returnUrl || getFirstAllowedRoute(existing) || "/";
      return res.redirect(returnUrl);
    }
    return next();
  }

  // 4. Allow static asset files (css, js, images, fonts, icons)
  if (/\.(css|js|ico|png|jpg|jpeg|svg|webp|woff2?|ttf|eot)$/i.test(req.path)) {
    return next();
  }

  // 5. Resolve active user session
  let user = null;
  try {
    user = await resolveSessionUser(req);
  } catch (err) {
    console.error("[Auth] Error resolving session user:", err.message);
  }

  if (!user) {
    if (req.path.startsWith("/api/")) {
      return res.status(401).json({
        status: "ERROR",
        error: "Unauthorized",
        message: "Please log in to access the OCPI Simulator API.",
      });
    }
    // Unauthenticated visitors landing on "/" see the public Welcome front page
    if (req.path === "/" || req.path === "/index.html") {
      return res.redirect("/welcome");
    }
    const returnUrl = encodeURIComponent(req.originalUrl || "/");
    return res.redirect(`/login?returnUrl=${returnUrl}`);
  }

  req.user = user;

  // 6. Super Admin has full access to everything
  if (user.isSuperAdmin) {
    return next();
  }

  // 7. Enforce API module permissions for normal users
  if (req.path.startsWith("/api/")) {
    const reqPages = getRequiredPagesForApi(req.path);
    if (reqPages) {
      if (reqPages.includes("SUPER_ADMIN_ONLY")) {
        return res.status(403).json({ status: "ERROR", error: "Forbidden: Super Admin access required." });
      }
      const allowed = reqPages.some((p) => (user.allowedPages || []).includes(p));
      if (!allowed) {
        return res.status(403).json({
          status: "ERROR",
          error: `Forbidden: Your account does not have access to this module (${reqPages.join(" / ")}).`,
        });
      }
    }
    return next();
  }

  // 8. Enforce Browser Page permissions for normal users
  const requiredPage = getRequiredPageForPath(req.path);
  if (requiredPage) {
    if (requiredPage === "SUPER_ADMIN_ONLY") {
      return sendForbiddenHtml(res, user, req.path);
    }
    if (!(user.allowedPages || []).includes(requiredPage)) {
      // If landing on "/" without handshakes permission, redirect smoothly to first allowed page
      if (req.path === "/" || req.path === "/index.html") {
        const firstUrl = getFirstAllowedRoute(user);
        if (firstUrl && firstUrl !== "/") {
          return res.redirect(firstUrl);
        }
      }
      return sendForbiddenHtml(res, user, req.path);
    }
  }

  return next();
}

module.exports = {
  AUTH_CREDENTIALS,
  SUPER_ADMIN_ID,
  ALL_PAGES,
  PAGE_TO_URL,
  COOKIE_NAME,
  hashPassword,
  verifyPasswordHash,
  timingSafeCompare,
  validateCredentials,
  verifyPassword,
  authenticateUser,
  createSessionToken,
  verifySessionToken,
  getSessionFromRequest,
  resolveSessionUser,
  isAuthenticated,
  getFirstAllowedRoute,
  setSessionCookie,
  clearSessionCookie,
  authMiddleware,
};
