const express = require("express");
const router = express.Router();
const {
  validateCredentials,
  createSessionToken,
  setSessionCookie,
  clearSessionCookie,
  getSessionFromRequest,
  AUTH_CREDENTIALS,
} = require("../services/authService");

/**
 * POST /api/auth/login
 * Body: { username, password }
 */
router.post("/login", (req, res) => {
  const { username, password } = req.body || {};

  if (!username || !password) {
    return res.status(400).json({
      success: false,
      error: "User ID and password are required.",
    });
  }

  if (!validateCredentials(username, password)) {
    return res.status(401).json({
      success: false,
      error: "Invalid User ID or Password.",
    });
  }

  const token = createSessionToken(username.trim());
  setSessionCookie(res, token);

  return res.json({
    success: true,
    message: "Logged in successfully.",
    user: {
      username: AUTH_CREDENTIALS.username,
    },
    token,
  });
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
router.get("/me", (req, res) => {
  const session = getSessionFromRequest(req);
  if (!session) {
    return res.json({
      authenticated: false,
    });
  }

  return res.json({
    authenticated: true,
    user: {
      username: session.username,
    },
  });
});

module.exports = router;
