const { resolveCertUser, hasPermission } = require("../services/certAuthService");

async function requireCertAuth(req, res, next) {
  try {
    const user = await resolveCertUser(req);
    if (!user) {
      if (req.path.startsWith("/api/") || req.originalUrl.startsWith("/api/certification/")) {
        return res.status(401).json({
          success: false,
          error: "Unauthorized. Please sign in to ChargeRoam CertLab.",
        });
      }
      const returnUrl = encodeURIComponent(req.originalUrl || "/certification/dashboard");
      return res.redirect(`/certification/login?returnUrl=${returnUrl}`);
    }
    req.certUser = user;
    return next();
  } catch (err) {
    console.error("[Certification][Auth] Session resolution failed:", err.message);
    return res.status(500).json({ success: false, error: "Authentication error." });
  }
}

function requireCertPermission(permission) {
  return (req, res, next) => {
    if (!req.certUser) {
      return res.status(401).json({ success: false, error: "Unauthorized." });
    }
    if (!hasPermission(req.certUser, permission)) {
      return res.status(403).json({
        success: false,
        error: `Forbidden: requires permission "${permission}".`,
      });
    }
    return next();
  };
}

function requireCertRoles(...allowedRoles) {
  return (req, res, next) => {
    if (!req.certUser) {
      return res.status(401).json({ success: false, error: "Unauthorized." });
    }
    if (!allowedRoles.includes(req.certUser.role)) {
      return res.status(403).json({
        success: false,
        error: `Forbidden: restricted to role(s) ${allowedRoles.join(", ")}.`,
      });
    }
    return next();
  };
}

module.exports = {
  requireCertAuth,
  requireCertPermission,
  requireCertRoles,
};
