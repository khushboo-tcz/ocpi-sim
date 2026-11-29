const crypto = require("node:crypto");

/**
 * Hardcoded authentication credentials for OCPI Simulator access.
 * User ID: ocpi-sim-2027
 * Password: admin@0cp12027
 */
const AUTH_CREDENTIALS = {
  username: "ocpi-sim-2027",
  password: "admin@0cp12027",
  altPassword: "admin@0cp!2027",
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
 * Validate user credentials against hardcoded user id and password.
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
 * Validate password against hardcoded admin passwords.
 */
function verifyPassword(password) {
  if (!password) return false;
  const rawPass = String(password);
  return (
    timingSafeCompare(rawPass, AUTH_CREDENTIALS.password) ||
    timingSafeCompare(rawPass, AUTH_CREDENTIALS.altPassword)
  );
}

/**
 * Create a cryptographically signed HMAC-SHA256 session token.
 */
function createSessionToken(username) {
  const payload = {
    username,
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
    if (payload.username !== AUTH_CREDENTIALS.username) {
      return null;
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
 * Extract verified session from request (via cookie or Bearer token).
 */
function getSessionFromRequest(req) {
  // 1. Check HttpOnly cookie
  const cookies = parseCookies(req);
  if (cookies[COOKIE_NAME]) {
    const session = verifySessionToken(cookies[COOKIE_NAME]);
    if (session) return session;
  }

  // 2. Check Authorization: Bearer header (optional fallback)
  const authHeader = req.headers.authorization || req.headers.Authorization;
  if (authHeader && typeof authHeader === "string" && authHeader.toLowerCase().startsWith("bearer ")) {
    const token = authHeader.slice(7).trim();
    const session = verifySessionToken(token);
    if (session) return session;
  }

  return null;
}

/**
 * Check if request is authenticated.
 */
function isAuthenticated(req) {
  return getSessionFromRequest(req) !== null;
}

/**
 * Set session cookie on HTTP response.
 */
function setSessionCookie(res, token) {
  const maxAgeSec = Math.floor(SESSION_MAX_AGE_MS / 1000);
  res.setHeader(
    "Set-Cookie",
    `${COOKIE_NAME}=${encodeURIComponent(token)}; Path=/; Max-Age=${maxAgeSec}; HttpOnly; SameSite=Lax`
  );
}

/**
 * Clear session cookie on HTTP response.
 */
function clearSessionCookie(res) {
  res.setHeader(
    "Set-Cookie",
    `${COOKIE_NAME}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax; Expires=Thu, 01 Jan 1970 00:00:00 GMT`
  );
}

/**
 * Authentication enforcement middleware.
 * - Leaves all external OCPI protocol endpoints (/ocpi/...) untouched.
 * - Allows auth endpoints (/api/auth/login, etc.) and login page (/login).
 * - Redirects unauthenticated browser page visits to /login?returnUrl=...
 * - Rejects unauthenticated internal API requests with HTTP 401.
 */
function authMiddleware(req, res, next) {
  // 1. Never intercept OCPI protocol endpoints (Token auth handled separately by OCPI routers)
  if (req.path.startsWith("/ocpi/")) {
    return next();
  }

  // 2. Allow auth API routes and admin clear-all (which enforces password confirmation directly)
  if (req.path.startsWith("/api/auth/") || req.path === "/api/admin/clear-all-data") {
    return next();
  }

  // 3. Allow login page routes
  if (req.path === "/login" || req.path === "/login.html") {
    if (isAuthenticated(req)) {
      const returnUrl = req.query.returnUrl || "/";
      return res.redirect(returnUrl);
    }
    return next();
  }

  // 4. Allow static asset files (css, js, images, fonts, icons)
  if (/\.(css|js|ico|png|jpg|jpeg|svg|webp|woff2?|ttf|eot)$/i.test(req.path)) {
    return next();
  }

  // 5. Check active session
  const session = getSessionFromRequest(req);
  if (session) {
    req.user = session;
    return next();
  }

  // 6. Unauthenticated API requests return 401 JSON
  if (req.path.startsWith("/api/")) {
    return res.status(401).json({
      status: "ERROR",
      error: "Unauthorized",
      message: "Please log in to access the OCPI Simulator API.",
    });
  }

  // 7. Unauthenticated browser page/docs visits redirect to /login
  const returnUrl = encodeURIComponent(req.originalUrl || "/");
  return res.redirect(`/login?returnUrl=${returnUrl}`);
}

module.exports = {
  AUTH_CREDENTIALS,
  COOKIE_NAME,
  validateCredentials,
  verifyPassword,
  createSessionToken,
  verifySessionToken,
  getSessionFromRequest,
  isAuthenticated,
  setSessionCookie,
  clearSessionCookie,
  authMiddleware,
};
