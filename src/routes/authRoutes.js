const express = require("express");
const router = express.Router();
const {
  authenticateUser,
  createSessionToken,
  setSessionCookie,
  clearSessionCookie,
  resolveSessionUser,
  getFirstAllowedRoute,
} = require("../services/authService");
const { recordUserActivity } = require("../services/userActivityService");

/**
 * POST /api/auth/login
 * Body: { username, password }
 */
router.post("/login", async (req, res) => {
  const { username, password } = req.body || {};

  if (!username || !password) {
    return res.status(400).json({
      success: false,
      error: "User ID and password are required.",
    });
  }

  try {
    const result = await authenticateUser(username, password);
    if (!result.ok) {
      recordUserActivity({
        userId: "ANONYMOUS",
        username: String(username).trim().toLowerCase(),
        displayName: String(username).trim(),
        role: "UNKNOWN",
        category: "AUTH",
        action: "LOGIN_FAILED",
        summary: `Failed login attempt for "${String(username).trim()}"`,
        method: "POST",
        path: "/api/auth/login",
        statusCode: 401,
        success: false,
        targetName: String(username).trim(),
        details: { reason: result.error || "Invalid credentials" },
        req,
      }).catch(() => {});
      return res.status(401).json({
        success: false,
        error: result.error || "Invalid User ID or Password.",
      });
    }

    const token = createSessionToken(result.user);
    setSessionCookie(res, token);

    recordUserActivity({
      user: result.user,
      category: "AUTH",
      action: "LOGIN",
      summary: `${result.user.displayName || result.user.username} logged in`,
      method: "POST",
      path: "/api/auth/login",
      statusCode: 200,
      success: true,
      targetId: result.user.id,
      targetName: result.user.username,
      details: { role: result.user.role },
      req,
    }).catch(() => {});

    return res.json({
      success: true,
      message: "Logged in successfully.",
      user: result.user,
      redirectUrl: getFirstAllowedRoute(result.user) || "/",
      token,
    });
  } catch (err) {
    console.error("[Auth] Login error:", err.message);
    return res.status(500).json({
      success: false,
      error: "Authentication failed: " + err.message,
    });
  }
});

/**
 * POST /api/auth/logout
 */
router.post("/logout", async (req, res) => {
  try {
    const user = await resolveSessionUser(req);
    if (user) {
      recordUserActivity({
        user,
        category: "AUTH",
        action: "LOGOUT",
        summary: `${user.displayName || user.username} signed out`,
        method: "POST",
        path: "/api/auth/logout",
        statusCode: 200,
        success: true,
        targetId: user.id,
        targetName: user.username,
        req,
      }).catch(() => {});
    }
  } catch {
    // ignore resolution errors on logout
  }
  clearSessionCookie(res);
  return res.json({
    success: true,
    message: "Logged out successfully.",
  });
});

/**
 * GET /api/auth/me
 */
router.get("/me", async (req, res) => {
  try {
    const user = await resolveSessionUser(req);
    if (!user) {
      return res.json({ authenticated: false });
    }
    return res.json({
      authenticated: true,
      user,
    });
  } catch (err) {
    return res.json({ authenticated: false });
  }
});

module.exports = router;
