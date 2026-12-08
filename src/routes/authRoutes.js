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
      return res.status(401).json({
        success: false,
        error: result.error || "Invalid User ID or Password.",
      });
    }

    const token = createSessionToken(result.user);
    setSessionCookie(res, token);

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
router.post("/logout", (req, res) => {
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
