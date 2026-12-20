const path = require("node:path");
const express = require("express");
const certApiRoutes = require("./routes/certApiRoutes");
const certCallbackRoutes = require("./routes/certCallbackRoutes");
const { resolveCertUser } = require("./services/certAuthService");
const { requireCertAuth } = require("./middleware/certAuthMiddleware");
const { ensureDefaultConfigs } = require("./services/certConfigService");
const { seedCatalogueFromJson } = require("./services/certCatalogueService");

const CERT_PUBLIC_DIR = path.join(__dirname, "..", "..", "public", "certification");

function buildCertPageRouter() {
  const router = express.Router();

  // Static assets (CSS/JS) under /certification/css, /certification/js
  router.use("/css", express.static(path.join(CERT_PUBLIC_DIR, "css")));
  router.use("/js", express.static(path.join(CERT_PUBLIC_DIR, "js")));

  // Public Certification login page
  router.get("/login", async (req, res) => {
    const existing = await resolveCertUser(req).catch(() => null);
    if (existing) {
      return res.redirect(req.query.returnUrl || "/certification/dashboard");
    }
    return res.sendFile(path.join(CERT_PUBLIC_DIR, "login.html"));
  });

  // Redirect bare /certification to dashboard or login
  router.get("/", (req, res) => res.redirect("/certification/dashboard"));

  // All authenticated Certification Tool pages
  const pageMap = {
    "/dashboard": "dashboard.html",
    "/projects": "projects.html",
    "/projects/new": "projects.html",
    "/projects/:id": "project-detail.html",
    "/catalogue": "catalogue.html",
    "/execute": "execute.html",
    "/history": "history.html",
    "/issues": "issues.html",
    "/reports": "reports.html",
    "/users": "users.html",
    "/config": "config.html",
    "/audit-logs": "audit-logs.html",
  };

  for (const [routePath, fileName] of Object.entries(pageMap)) {
    router.get(routePath, requireCertAuth, (req, res) => {
      return res.sendFile(path.join(CERT_PUBLIC_DIR, fileName));
    });
  }

  return router;
}

/**
 * Mount the entire OCPI Certification & Compliance Testing module onto the existing Express app.
 * Designed as a clean vertical slice for straightforward future standalone extraction.
 */
function mountCertificationModule(app) {
  app.use("/ocpi-cert", certCallbackRoutes);
  app.use("/api/certification", certApiRoutes);
  app.use("/certification", buildCertPageRouter());
}

/**
 * Idempotent boot-time initialization (default configs + OCPI 2.2.1 test-case catalogue seeding).
 */
async function initCertificationModule() {
  try {
    await ensureDefaultConfigs();
    await seedCatalogueFromJson();
  } catch (err) {
    console.warn("[Certification] Initialization warning:", err.message);
  }
}

module.exports = {
  mountCertificationModule,
  initCertificationModule,
};
