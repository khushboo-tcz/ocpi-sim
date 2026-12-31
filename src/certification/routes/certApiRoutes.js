const express = require("express");
const router = express.Router();
const CertProject = require("../models/CertProject");
const CertTestCase = require("../models/CertTestCase");
const CertExecution = require("../models/CertExecution");
const CertReport = require("../models/CertReport");
const {
  authenticateCertUser,
  createCertSessionToken,
  setCertSessionCookie,
  clearCertSessionCookie,
  resolveCertUser,
  hasPermission,
} = require("../services/certAuthService");
const {
  requireCertAuth,
  requireCertPermission,
} = require("../middleware/certAuthMiddleware");
const {
  listCertUsers,
  createCertUser,
  updateCertUser,
  deleteCertUser,
} = require("../services/certUserService");
const {
  listProjectsForUser,
  getProjectDocForUser,
  createProject,
  updateProject,
  sanitizeProjectForResponse,
} = require("../services/certProjectService");
const { runConnectivityCheck } = require("../services/certConnectivityService");
const {
  checkEndpointMatrix,
  updateEndpointChecklistItem,
  updateEndpointOverride,
  findImpactedTestCases,
} = require("../services/certEndpointMatrixService");
const { getApplicableTestCasesForProject } = require("../services/certCatalogueService");
const {
  listCatalogue,
  seedCatalogueFromJson,
  DEFAULT_JSON_PATH,
} = require("../services/certCatalogueService");
const {
  executeSingleTestCase,
  executeBatch,
  recordManualResult,
  toggleWarningIgnored,
  clearTestCaseExecutions,
  getProjectTestMatrix,
} = require("../services/certExecutionService");
const { listProjectIssues, updateIssueLifecycle } = require("../services/certIssueService");
const {
  generateReportDraft,
  transitionReportStatus,
  renderReportPdfBuffer,
  renderReportExcelBuffer,
  renderReportMarkdown,
} = require("../services/certReportService");
const { getAllConfigs, updateConfig } = require("../services/certConfigService");
const { recordCertAudit, listCertAuditLogs } = require("../services/certAuditService");
const { getCallbackEvents } = require("../engine/callbackRegistry");
const { listSchemasForVersion, getRawSchema } = require("../engine/schemaValidator");

/* -------------------------------------------------------------------------- */
/* PUBLIC CERTIFICATION AUTH ROUTES                                           */
/* -------------------------------------------------------------------------- */
router.post("/auth/login", async (req, res) => {
  const { username, password } = req.body || {};
  try {
    const result = await authenticateCertUser(username, password);
    if (!result.ok) {
      await recordCertAudit({
        username: String(username || "").trim(),
        role: "UNKNOWN",
        category: "AUTH",
        action: "CERT_LOGIN_FAILED",
        summary: `Failed certification login for "${String(username || "").trim()}"`,
        req,
        success: false,
      });
      return res.status(401).json({ success: false, error: result.error });
    }
    const token = createCertSessionToken(result.user);
    setCertSessionCookie(res, token);
    await recordCertAudit({
      user: result.user,
      category: "AUTH",
      action: "CERT_LOGIN",
      summary: `${result.user.displayName} signed in to Certification Tool`,
      targetType: "User",
      targetId: result.user.id,
      req,
    });
    return res.json({
      success: true,
      user: result.user,
      redirectUrl: "/certification/dashboard",
    });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

router.post("/auth/logout", async (req, res) => {
  const user = await resolveCertUser(req).catch(() => null);
  if (user) {
    await recordCertAudit({
      user,
      category: "AUTH",
      action: "CERT_LOGOUT",
      summary: `${user.displayName} signed out of Certification Tool`,
      req,
    });
  }
  clearCertSessionCookie(res);
  return res.json({ success: true });
});

router.get("/auth/me", async (req, res) => {
  const user = await resolveCertUser(req).catch(() => null);
  if (!user) return res.json({ authenticated: false });
  return res.json({ authenticated: true, user });
});

/* -------------------------------------------------------------------------- */
/* ALL ROUTES BELOW REQUIRE CERTIFICATION AUTHENTICATION                      */
/* -------------------------------------------------------------------------- */
router.use(requireCertAuth);

/* -------------------- Dashboard Summary -------------------- */
router.get("/dashboard/summary", async (req, res) => {
  try {
    const projects = await listProjectsForUser(req.certUser);
    const projectIds = projects.map((p) => p._id);
    const [totalTestCases, recentExecutions, recentReports, recentAudit, issuesData] =
      await Promise.all([
        CertTestCase.countDocuments({ isActive: true }),
        CertExecution.find({ projectId: { $in: projectIds } }).sort({ executedAt: -1 }).limit(12).lean(),
        CertReport.find({ projectId: { $in: projectIds } }).sort({ createdAt: -1 }).limit(8).lean(),
        hasPermission(req.certUser, "audit:view")
          ? listCertAuditLogs({ limit: 15 }).then((r) => r.items)
          : Promise.resolve([]),
        listProjectIssues({ projectId: projectIds.length ? { $in: projectIds } : null }),
      ]);

    const statusCounts = {};
    let certified = 0;
    let avgCompliance = 0;
    let scoredCount = 0;
    for (const p of projects) {
      statusCounts[p.status] = (statusCounts[p.status] || 0) + 1;
      if (p.status === "CERTIFIED" || p.status === "CERTIFIED_WITH_OBSERVATIONS") certified += 1;
      if (p.latestScore?.executed > 0) {
        avgCompliance += p.latestScore.compliancePct || 0;
        scoredCount += 1;
      }
    }

    return res.json({
      success: true,
      stats: {
        totalProjects: projects.length,
        cpoProjects: projects.filter((p) => p.ocpiConfig?.role === "CPO").length,
        emspProjects: projects.filter((p) => p.ocpiConfig?.role === "EMSP").length,
        certifiedProjects: certified,
        avgCompliancePct: scoredCount ? Math.round((avgCompliance / scoredCount) * 100) / 100 : 0,
        totalCatalogueCases: totalTestCases,
        openIssues: issuesData.summary.open,
        breakingIssues: issuesData.summary.breaking,
        statusCounts,
      },
      projects: projects.slice(0, 8),
      recentExecutions,
      recentReports,
      recentAudit,
    });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

/* -------------------- Certification User Management -------------------- */
router.get("/users", requireCertPermission("users:manage"), async (req, res) => {
  try {
    const users = await listCertUsers();
    return res.json({ success: true, users });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

router.post("/users", requireCertPermission("users:manage"), async (req, res) => {
  try {
    const user = await createCertUser({ ...req.body, createdBy: req.certUser.username });
    await recordCertAudit({
      user: req.certUser,
      category: "USER",
      action: "CREATE_CERT_USER",
      summary: `Created certification user "${user.username}" (${user.role})`,
      targetType: "CertUser",
      targetId: user.id,
      req,
    });
    return res.status(201).json({ success: true, user });
  } catch (err) {
    return res.status(400).json({ success: false, error: err.message });
  }
});

router.patch("/users/:id", requireCertPermission("users:manage"), async (req, res) => {
  try {
    const user = await updateCertUser(req.params.id, req.body || {});
    await recordCertAudit({
      user: req.certUser,
      category: "USER",
      action: "UPDATE_CERT_USER",
      summary: `Updated certification user "${user.username}"`,
      targetType: "CertUser",
      targetId: user.id,
      metadata: { role: user.role, isActive: user.isActive },
      req,
    });
    return res.json({ success: true, user });
  } catch (err) {
    return res.status(400).json({ success: false, error: err.message });
  }
});

router.delete("/users/:id", requireCertPermission("users:manage"), async (req, res) => {
  try {
    const deleted = await deleteCertUser(req.params.id);
    await recordCertAudit({
      user: req.certUser,
      category: "USER",
      action: "DELETE_CERT_USER",
      summary: `Deleted certification user "${deleted.username}"`,
      targetType: "CertUser",
      targetId: deleted.id,
      req,
    });
    return res.json({ success: true });
  } catch (err) {
    return res.status(400).json({ success: false, error: err.message });
  }
});

// List selectable engineers (for project assignment dropdown)
router.get("/engineers", async (req, res) => {
  try {
    const users = await listCertUsers();
    return res.json({
      success: true,
      engineers: users
        .filter((u) => u.isActive && ["CERT_ENGINEER", "CERT_ADMIN", "SUPER_ADMIN"].includes(u.role))
        .map((u) => ({ id: u.id, username: u.username, displayName: u.displayName, role: u.role })),
    });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

/* -------------------- Certification Projects -------------------- */
router.get("/projects", async (req, res) => {
  try {
    const projects = await listProjectsForUser(req.certUser, req.query || {});
    return res.json({ success: true, projects });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

router.post("/projects", requireCertPermission("projects:create"), async (req, res) => {
  try {
    const project = await createProject(req.body || {}, req.certUser);
    await recordCertAudit({
      user: req.certUser,
      projectId: project._id,
      category: "PROJECT",
      action: "CREATE_PROJECT",
      summary: `Created ${project.ocpiConfig.role} certification project "${project.assessmentId}" for ${project.clientInfo.companyName}`,
      targetType: "CertProject",
      targetId: project._id,
      req,
    });
    return res.status(201).json({ success: true, project });
  } catch (err) {
    return res.status(400).json({ success: false, error: err.message });
  }
});

router.get("/projects/:id", async (req, res) => {
  try {
    const doc = await getProjectDocForUser(req.params.id, req.certUser);
    if (!doc) return res.status(404).json({ success: false, error: "Project not found or access denied." });
    const [matrixData, issuesData, reports, audit] = await Promise.all([
      getProjectTestMatrix(doc),
      listProjectIssues({ projectId: doc._id }),
      CertReport.find({ projectId: doc._id }).sort({ versionNumber: -1 }).select("-detailedResults").lean(),
      listCertAuditLogs({ projectId: doc._id, limit: 50 }),
    ]);
    return res.json({
      success: true,
      project: sanitizeProjectForResponse(doc),
      score: matrixData.score,
      matrix: matrixData.matrix,
      issuesSummary: issuesData.summary,
      reports,
      auditLogs: audit.items,
      callbackEvents: getCallbackEvents(doc._id, doc.ocpiConfig.callbackRunToken, 30),
    });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

router.patch("/projects/:id", async (req, res) => {
  try {
    if (
      !hasPermission(req.certUser, "projects:edit") &&
      !hasPermission(req.certUser, "projects:edit_assigned")
    ) {
      return res.status(403).json({ success: false, error: "Forbidden." });
    }
    const doc = await getProjectDocForUser(req.params.id, req.certUser);
    if (!doc) return res.status(404).json({ success: false, error: "Project not found or access denied." });
    const updated = await updateProject(doc, req.body || {}, req.certUser);
    await recordCertAudit({
      user: req.certUser,
      projectId: doc._id,
      category: "PROJECT",
      action: "UPDATE_PROJECT",
      summary: `Updated configuration for project ${doc.assessmentId}`,
      targetType: "CertProject",
      targetId: doc._id,
      req,
    });
    return res.json({ success: true, project: updated });
  } catch (err) {
    return res.status(400).json({ success: false, error: err.message });
  }
});

router.delete("/projects/:id", requireCertPermission("projects:delete"), async (req, res) => {
  try {
    const doc = await CertProject.findByIdAndDelete(req.params.id).lean();
    if (!doc) return res.status(404).json({ success: false, error: "Project not found." });
    await recordCertAudit({
      user: req.certUser,
      category: "PROJECT",
      action: "DELETE_PROJECT",
      summary: `Deleted certification project ${doc.assessmentId}`,
      targetType: "CertProject",
      targetId: doc._id,
      req,
    });
    return res.json({ success: true });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

/* -------------------- Connectivity Preflight -------------------- */
router.post("/projects/:id/endpoint-matrix", requireCertPermission("connectivity:run"), async (req, res) => {
  try {
    const doc = await getProjectDocForUser(req.params.id, req.certUser);
    if (!doc) return res.status(404).json({ success: false, error: "Project not found or access denied." });
    const runProbes = req.body?.runProbes !== false;
    const matrix = await checkEndpointMatrix(doc, { runProbes });
    await recordCertAudit({
      user: req.certUser,
      projectId: doc._id,
      category: "CONNECTIVITY",
      action: "CHECK_ENDPOINT_MATRIX",
      summary: `Checked OCPI ${matrix.version} endpoint & method matrix for ${doc.assessmentId} (${matrix.summary.level1Available}/${matrix.summary.level1Required} Level 1 modules, ${matrix.summary.http200WithOcpiError ?? 0} HTTP 200 OCPI errors)`,
      targetType: "CertProject",
      targetId: doc._id,
      metadata: { runProbes, summary: matrix.summary },
      req,
    });
    return res.json({ success: true, endpointMatrix: matrix, project: sanitizeProjectForResponse(doc) });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

router.patch("/projects/:id/endpoint-matrix/checklist/:itemId", requireCertPermission("connectivity:run"), async (req, res) => {
  try {
    const doc = await getProjectDocForUser(req.params.id, req.certUser);
    if (!doc) return res.status(404).json({ success: false, error: "Project not found or access denied." });
    const { reviewStatus, reviewNotes } = req.body || {};
    const out = await updateEndpointChecklistItem(doc, req.params.itemId, {
      reviewStatus,
      reviewNotes,
      user: req.certUser,
    });
    await recordCertAudit({
      user: req.certUser,
      projectId: doc._id,
      category: "CONNECTIVITY",
      action: "REVIEW_PRECHECK_ITEM",
      summary: `Marked pre-check ${out.item.id} as ${out.item.reviewStatus} on ${doc.assessmentId}`,
      targetType: "CertProject",
      targetId: doc._id,
      metadata: { itemId: out.item.id, reviewStatus: out.item.reviewStatus },
      req,
    });
    return res.json({ success: true, item: out.item, endpointMatrix: out.matrix });
  } catch (err) {
    return res.status(400).json({ success: false, error: err.message });
  }
});

router.patch("/projects/:id/endpoint-matrix/override", requireCertPermission("connectivity:run"), async (req, res) => {
  try {
    const doc = await getProjectDocForUser(req.params.id, req.certUser);
    if (!doc) return res.status(404).json({ success: false, error: "Project not found or access denied." });
    const { module: modId, method = "ALL", state = "AUTO", note = "" } = req.body || {};
    const out = await updateEndpointOverride(doc, {
      module: modId,
      method,
      state,
      note,
      user: req.certUser,
    });
    await recordCertAudit({
      user: req.certUser,
      projectId: doc._id,
      category: "CONNECTIVITY",
      action: "SET_ENDPOINT_OVERRIDE",
      summary: `Set endpoint override ${out.key} = ${state} on ${doc.assessmentId}${note ? ` (${note})` : ""}`,
      targetType: "CertProject",
      targetId: doc._id,
      metadata: { key: out.key, state, note },
      req,
    });
    return res.json({ success: true, ...out });
  } catch (err) {
    return res.status(400).json({ success: false, error: err.message });
  }
});

router.post("/projects/:id/endpoint-matrix/apply-na", requireCertPermission("tests:execute"), async (req, res) => {
  try {
    const doc = await getProjectDocForUser(req.params.id, req.certUser);
    if (!doc) return res.status(404).json({ success: false, error: "Project not found or access denied." });
    const { module: modId, method = "ALL", reason = "" } = req.body || {};
    if (!modId) return res.status(400).json({ success: false, error: "module is required." });

    const applicable = await getApplicableTestCasesForProject(doc);
    const impacted = findImpactedTestCases(applicable, modId, method);
    if (!impacted.length) {
      return res.json({ success: true, appliedCount: 0, testCaseIds: [] });
    }

    const cleanReason =
      String(reason || "").trim() ||
      `Endpoint ${modId}${method !== "ALL" ? ` ${method}` : ""} not available / not implemented by client (marked via Endpoint Pre-Check).`;

    let score = null;
    const appliedIds = [];
    for (const tc of impacted) {
      const out = await recordManualResult({
        projectDoc: doc,
        testCaseId: tc.testCaseId,
        status: "NOT_APPLICABLE",
        actualSummary: `Not applicable — ${modId}${method !== "ALL" ? ` ${method}` : ""} unavailable`,
        remarks: cleanReason,
        user: req.certUser,
      });
      score = out.score;
      appliedIds.push(tc.testCaseId);
    }

    await recordCertAudit({
      user: req.certUser,
      projectId: doc._id,
      category: "EXECUTION",
      action: "APPLY_ENDPOINT_NA",
      summary: `Marked ${appliedIds.length} test case(s) as NOT_APPLICABLE due to missing ${modId}${method !== "ALL" ? ` ${method}` : ""} on ${doc.assessmentId}`,
      targetType: "CertProject",
      targetId: doc._id,
      metadata: { module: modId, method, testCaseIds: appliedIds, reason: cleanReason },
      req,
    });
    return res.json({ success: true, appliedCount: appliedIds.length, testCaseIds: appliedIds, score });
  } catch (err) {
    return res.status(400).json({ success: false, error: err.message });
  }
});

router.post("/projects/:id/connectivity", requireCertPermission("connectivity:run"), async (req, res) => {
  try {
    const doc = await getProjectDocForUser(req.params.id, req.certUser);
    if (!doc) return res.status(404).json({ success: false, error: "Project not found or access denied." });
    const result = await runConnectivityCheck(doc);
    await recordCertAudit({
      user: req.certUser,
      projectId: doc._id,
      category: "CONNECTIVITY",
      action: "RUN_CONNECTIVITY_CHECK",
      summary: `Connectivity check for ${doc.assessmentId}: ${result.summary}`,
      targetType: "CertProject",
      targetId: doc._id,
      metadata: { overallStatus: result.overallStatus },
      req,
    });
    return res.json({ success: true, connectivity: result, project: sanitizeProjectForResponse(doc) });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

/* -------------------- Test Case Catalogue -------------------- */
router.get("/catalogue", async (req, res) => {
  try {
    const [items, allActive] = await Promise.all([
      listCatalogue(req.query || {}),
      CertTestCase.find({ isActive: true }).select("verificationStatus module").lean(),
    ]);
    const modules = [...new Set(allActive.map((i) => i.module))];
    const verificationSummary = {
      total: allActive.length,
      confirmed: allActive.filter((i) => i.verificationStatus === "CONFIRMED").length,
      needsRevision: allActive.filter((i) => i.verificationStatus === "NEEDS_REVISION").length,
      pending: allActive.filter((i) => !i.verificationStatus || i.verificationStatus === "PENDING").length,
    };
    return res.json({
      success: true,
      total: items.length,
      modules,
      verificationSummary,
      schemas221: listSchemasForVersion("2.2.1").length,
      items,
    });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

router.post("/catalogue", requireCertPermission("catalogue:manage"), async (req, res) => {
  try {
    const created = await CertTestCase.create(req.body || {});
    await recordCertAudit({
      user: req.certUser,
      category: "CATALOGUE",
      action: "CREATE_TESTCASE",
      summary: `Added test case ${created.testCaseId} (${created.ocpiVersion})`,
      targetType: "CertTestCase",
      targetId: created._id,
      req,
    });
    return res.status(201).json({ success: true, item: created });
  } catch (err) {
    return res.status(400).json({ success: false, error: err.message });
  }
});

router.patch("/catalogue/:id/verify", async (req, res) => {
  try {
    if (
      !hasPermission(req.certUser, "catalogue:manage") &&
      !hasPermission(req.certUser, "tests:execute")
    ) {
      return res.status(403).json({ success: false, error: "Forbidden: insufficient permission to verify test cases." });
    }
    const { verificationStatus, verificationNotes } = req.body || {};
    const allowed = ["PENDING", "CONFIRMED", "NEEDS_REVISION"];
    const nextStatus = allowed.includes(String(verificationStatus || "").toUpperCase())
      ? String(verificationStatus).toUpperCase()
      : "CONFIRMED";

    const update = {
      verificationStatus: nextStatus,
      verifiedBy: nextStatus === "PENDING" ? "" : (req.certUser.displayName || req.certUser.username),
      verifiedAt: nextStatus === "PENDING" ? null : new Date(),
    };
    if (verificationNotes !== undefined) {
      update.verificationNotes = String(verificationNotes || "").trim().slice(0, 1000);
    }

    const updated = await CertTestCase.findByIdAndUpdate(
      req.params.id,
      { $set: update },
      { new: true }
    ).lean();
    if (!updated) return res.status(404).json({ success: false, error: "Test case not found." });

    await recordCertAudit({
      user: req.certUser,
      category: "CATALOGUE",
      action: "VERIFY_TESTCASE",
      summary: `Marked test case ${updated.testCaseId} verification as ${nextStatus}`,
      targetType: "CertTestCase",
      targetId: updated._id,
      metadata: { verificationStatus: nextStatus, verificationNotes: update.verificationNotes },
      req,
    });
    return res.json({ success: true, item: updated });
  } catch (err) {
    return res.status(400).json({ success: false, error: err.message });
  }
});

router.patch("/catalogue/:id", requireCertPermission("catalogue:manage"), async (req, res) => {
  try {
    const updated = await CertTestCase.findByIdAndUpdate(req.params.id, { $set: req.body || {} }, { new: true }).lean();
    if (!updated) return res.status(404).json({ success: false, error: "Test case not found." });
    await recordCertAudit({
      user: req.certUser,
      category: "CATALOGUE",
      action: "UPDATE_TESTCASE",
      summary: `Updated test case ${updated.testCaseId}`,
      targetType: "CertTestCase",
      targetId: updated._id,
      req,
    });
    return res.json({ success: true, item: updated });
  } catch (err) {
    return res.status(400).json({ success: false, error: err.message });
  }
});

router.get("/catalogue/reseed", (req, res) => res.status(405).json({ success: false, error: "Use POST." }));

router.get("/schemas/:schemaName", async (req, res) => {
  const schemaName = String(req.params.schemaName || "").trim();
  const schema = getRawSchema(schemaName);
  if (!schema) {
    return res.status(404).json({ success: false, error: `Schema "${schemaName}" not found.` });
  }
  return res.json({ success: true, schemaName, schema });
});

router.post("/catalogue/reseed", requireCertPermission("catalogue:manage"), async (req, res) => {
  try {
    const result = await seedCatalogueFromJson(DEFAULT_JSON_PATH);
    return res.json({ success: true, ...result });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

/* -------------------- Execution Engine -------------------- */
router.post("/projects/:id/execute", requireCertPermission("tests:execute"), async (req, res) => {
  try {
    const doc = await getProjectDocForUser(req.params.id, req.certUser);
    if (!doc) return res.status(404).json({ success: false, error: "Project not found or access denied." });

    const { module: moduleName, testCaseIds, context } = req.body || {};
    const out = await executeBatch({
      projectDoc: doc,
      moduleName: moduleName || null,
      testCaseIds: Array.isArray(testCaseIds) ? testCaseIds : null,
      user: req.certUser,
      ctx: context || {},
    });

    await recordCertAudit({
      user: req.certUser,
      projectId: doc._id,
      category: "EXECUTION",
      action: "EXECUTE_TESTS",
      summary: `Executed ${out.executedCount} test(s) on ${doc.assessmentId}${moduleName ? ` (${moduleName})` : ""} — Compliance: ${out.score?.overall?.compliancePct ?? 0}%`,
      targetType: "CertProject",
      targetId: doc._id,
      metadata: { runId: out.runId, executedCount: out.executedCount, moduleName },
      req,
    });

    return res.json({ success: true, ...out });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

router.delete("/projects/:id/executions/testcase/:testCaseId", requireCertPermission("tests:execute"), async (req, res) => {
  try {
    const doc = await getProjectDocForUser(req.params.id, req.certUser);
    if (!doc) return res.status(404).json({ success: false, error: "Project not found or access denied." });

    const out = await clearTestCaseExecutions({
      projectDoc: doc,
      testCaseId: req.params.testCaseId,
    });
    await recordCertAudit({
      user: req.certUser,
      projectId: doc._id,
      category: "EXECUTION",
      action: "CLEAR_TESTCASE_EXECUTIONS",
      summary: `Cleared ${out.deletedCount} execution(s) and waived flags for ${out.testCaseId} on ${doc.assessmentId}`,
      targetType: "CertProject",
      targetId: doc._id,
      metadata: { testCaseId: out.testCaseId, deletedCount: out.deletedCount },
      req,
    });
    return res.json({ success: true, ...out });
  } catch (err) {
    return res.status(400).json({ success: false, error: err.message });
  }
});

router.patch("/projects/:id/executions/:executionId/warnings", requireCertPermission("tests:execute"), async (req, res) => {
  try {
    const doc = await getProjectDocForUser(req.params.id, req.certUser);
    if (!doc) return res.status(404).json({ success: false, error: "Project not found or access denied." });
    const { rule, ignored, reason } = req.body || {};
    if (!rule) return res.status(400).json({ success: false, error: "Warning rule name is required." });

    const out = await toggleWarningIgnored({
      projectDoc: doc,
      executionId: req.params.executionId,
      rule,
      ignored: ignored !== false,
      reason: reason || "",
      user: req.certUser,
    });
    await recordCertAudit({
      user: req.certUser,
      projectId: doc._id,
      category: "EXECUTION",
      action: ignored !== false ? "ACCEPT_WARNING" : "RESTORE_WARNING",
      summary: `${ignored !== false ? "Accepted/ignored" : "Restored"} warning "${rule}" on ${out.execution.testCaseId} → ${out.execution.status}`,
      targetType: "CertExecution",
      targetId: out.execution.executionId,
      metadata: { rule, ignored: ignored !== false, reason: reason || "" },
      req,
    });
    return res.json({ success: true, ...out });
  } catch (err) {
    return res.status(400).json({ success: false, error: err.message });
  }
});

router.post("/projects/:id/executions/manual", requireCertPermission("tests:execute"), async (req, res) => {
  try {
    const doc = await getProjectDocForUser(req.params.id, req.certUser);
    if (!doc) return res.status(404).json({ success: false, error: "Project not found or access denied." });

    const out = await recordManualResult({
      projectDoc: doc,
      ...(req.body || {}),
      user: req.certUser,
    });
    await recordCertAudit({
      user: req.certUser,
      projectId: doc._id,
      category: "EXECUTION",
      action: "RECORD_MANUAL_RESULT",
      summary: `Recorded ${out.execution.status} for ${out.execution.testCaseId} on ${doc.assessmentId}`,
      targetType: "CertExecution",
      targetId: out.execution.executionId,
      req,
    });
    return res.status(201).json({ success: true, ...out });
  } catch (err) {
    return res.status(400).json({ success: false, error: err.message });
  }
});

router.get("/executions", async (req, res) => {
  try {
    const { projectId, module: mod, status, severity, testCaseId, limit = 150 } = req.query || {};
    const filter = {};
    if (projectId) {
      const doc = await getProjectDocForUser(projectId, req.certUser);
      if (!doc) return res.status(403).json({ success: false, error: "Access denied." });
      filter.projectId = doc._id;
    } else if (!hasPermission(req.certUser, "projects:view_all")) {
      const mine = await listProjectsForUser(req.certUser);
      filter.projectId = { $in: mine.map((p) => p._id) };
    }
    if (mod) filter.module = mod;
    if (status) filter.status = status;
    if (severity) filter.severity = severity;
    if (testCaseId) filter.testCaseId = String(testCaseId).toUpperCase();

    const items = await CertExecution.find(filter)
      .sort({ executedAt: -1 })
      .limit(Math.min(Number(limit) || 150, 500))
      .lean();
    return res.json({ success: true, items });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

/* -------------------- Issues & RCA -------------------- */
router.get("/issues", async (req, res) => {
  try {
    const { projectId, severity, lifecycle, module: moduleName, breakingOnly } = req.query || {};
    let scopedProjectId = null;
    if (projectId) {
      const doc = await getProjectDocForUser(projectId, req.certUser);
      if (!doc) return res.status(403).json({ success: false, error: "Access denied." });
      scopedProjectId = doc._id;
    } else if (!hasPermission(req.certUser, "projects:view_all")) {
      const mine = await listProjectsForUser(req.certUser);
      scopedProjectId = { $in: mine.map((p) => p._id) };
    }
    const data = await listProjectIssues({
      projectId: scopedProjectId,
      severity,
      lifecycle,
      moduleName,
      breakingOnly: breakingOnly === "true",
    });
    return res.json({ success: true, ...data });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

router.patch("/issues/:executionId", requireCertPermission("issues:manage"), async (req, res) => {
  try {
    const updated = await updateIssueLifecycle(req.params.executionId, req.body || {});
    await recordCertAudit({
      user: req.certUser,
      projectId: updated.projectId,
      category: "ISSUE",
      action: "UPDATE_ISSUE",
      summary: `Updated issue ${updated.testCaseId} lifecycle to ${updated.issueLifecycle}`,
      targetType: "CertExecution",
      targetId: updated.executionId,
      req,
    });
    return res.json({ success: true, issue: updated });
  } catch (err) {
    return res.status(400).json({ success: false, error: err.message });
  }
});

/* -------------------- Reports & Approvals -------------------- */
router.get("/reports", async (req, res) => {
  try {
    const filter = {};
    if (req.query.projectId) {
      const doc = await getProjectDocForUser(req.query.projectId, req.certUser);
      if (!doc) return res.status(403).json({ success: false, error: "Access denied." });
      filter.projectId = doc._id;
    } else if (!hasPermission(req.certUser, "projects:view_all")) {
      const mine = await listProjectsForUser(req.certUser);
      filter.projectId = { $in: mine.map((p) => p._id) };
    }
    const reports = await CertReport.find(filter)
      .sort({ createdAt: -1 })
      .select("-detailedResults")
      .lean();
    return res.json({ success: true, reports });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

router.post("/projects/:id/reports", requireCertPermission("reports:generate"), async (req, res) => {
  try {
    const doc = await getProjectDocForUser(req.params.id, req.certUser);
    if (!doc) return res.status(404).json({ success: false, error: "Project not found or access denied." });
    const report = await generateReportDraft({
      projectDoc: doc,
      user: req.certUser,
      remarks: req.body?.remarks || "",
    });
    await recordCertAudit({
      user: req.certUser,
      projectId: doc._id,
      category: "REPORT",
      action: "GENERATE_REPORT",
      summary: `Generated report ${report.reportId} (v${report.versionNumber}) for ${doc.assessmentId} — Decision: ${report.decision}`,
      targetType: "CertReport",
      targetId: report.reportId,
      req,
    });
    return res.status(201).json({ success: true, report });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

router.get("/reports/:reportId", async (req, res) => {
  try {
    const report = await CertReport.findOne({ reportId: req.params.reportId }).lean();
    if (!report) return res.status(404).json({ success: false, error: "Report not found." });
    const doc = await getProjectDocForUser(report.projectId, req.certUser);
    if (!doc) return res.status(403).json({ success: false, error: "Access denied." });
    return res.json({ success: true, report });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

router.post("/reports/:reportId/workflow", async (req, res) => {
  try {
    const { action, decision, comment } = req.body || {};
    if (["APPROVE", "REJECT"].includes(action) && !hasPermission(req.certUser, "reports:approve")) {
      return res.status(403).json({ success: false, error: "Only Certification Administrator or Super Admin can approve/reject reports." });
    }
    if (action === "SUBMIT" && !hasPermission(req.certUser, "reports:generate")) {
      return res.status(403).json({ success: false, error: "Forbidden." });
    }
    const report = await transitionReportStatus(req.params.reportId, {
      action,
      decision,
      comment,
      user: req.certUser,
    });
    await recordCertAudit({
      user: req.certUser,
      projectId: report.projectId,
      category: "REPORT",
      action: `REPORT_${action}`,
      summary: `Report ${report.reportId} transitioned to ${report.status} (${report.decision})`,
      targetType: "CertReport",
      targetId: report.reportId,
      req,
    });
    return res.json({ success: true, report });
  } catch (err) {
    return res.status(400).json({ success: false, error: err.message });
  }
});

router.get("/reports/:reportId/export/pdf", requireCertPermission("reports:view"), async (req, res) => {
  try {
    const report = await CertReport.findOne({ reportId: req.params.reportId }).lean();
    if (!report) return res.status(404).json({ success: false, error: "Report not found." });
    const doc = await getProjectDocForUser(report.projectId, req.certUser);
    if (!doc) return res.status(403).json({ success: false, error: "Access denied." });

    const isInline = req.query.inline === "1" || req.query.preview === "1";
    const buffer = await renderReportPdfBuffer(report);
    await recordCertAudit({
      user: req.certUser,
      projectId: report.projectId,
      category: "REPORT",
      action: isInline ? "PREVIEW_REPORT_PDF" : "EXPORT_REPORT_PDF",
      summary: `${isInline ? "Previewed" : "Downloaded"} PDF report ${report.reportId}`,
      targetType: "CertReport",
      targetId: report.reportId,
      req,
    });
    const safeName = String(report.certificateNumber || report.reportId).replace(/["\r\n]/g, "_");
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, private");
    res.setHeader("Content-Disposition", `${isInline ? "inline" : "attachment"}; filename="${safeName}.pdf"`);
    return res.send(buffer);
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

router.get("/reports/:reportId/export/excel", requireCertPermission("reports:view"), async (req, res) => {
  try {
    const report = await CertReport.findOne({ reportId: req.params.reportId }).lean();
    if (!report) return res.status(404).json({ success: false, error: "Report not found." });
    const doc = await getProjectDocForUser(report.projectId, req.certUser);
    if (!doc) return res.status(403).json({ success: false, error: "Access denied." });

    const buffer = await renderReportExcelBuffer(report);
    await recordCertAudit({
      user: req.certUser,
      projectId: report.projectId,
      category: "REPORT",
      action: "EXPORT_REPORT_EXCEL",
      summary: `Downloaded Excel report ${report.reportId}`,
      targetType: "CertReport",
      targetId: report.reportId,
      req,
    });
    res.setHeader(
      "Content-Type",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    );
    res.setHeader("Content-Disposition", `attachment; filename="${report.certificateNumber || report.reportId}.xlsx"`);
    return res.send(Buffer.from(buffer));
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

router.get("/reports/:reportId/export/md", requireCertPermission("reports:view"), async (req, res) => {
  try {
    const report = await CertReport.findOne({ reportId: req.params.reportId }).lean();
    if (!report) return res.status(404).json({ success: false, error: "Report not found." });
    const doc = await getProjectDocForUser(report.projectId, req.certUser);
    if (!doc) return res.status(403).json({ success: false, error: "Access denied." });

    const buffer = renderReportMarkdown(report);
    await recordCertAudit({
      user: req.certUser,
      projectId: report.projectId,
      category: "REPORT",
      action: "EXPORT_REPORT_MD",
      summary: `Downloaded Markdown report ${report.reportId}`,
      targetType: "CertReport",
      targetId: report.reportId,
      req,
    });
    res.setHeader("Content-Type", "text/markdown; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="${report.certificateNumber || report.reportId}.md"`);
    return res.send(buffer);
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

/* -------------------- Configurations -------------------- */
router.get("/config", async (req, res) => {
  try {
    const configs = await getAllConfigs();
    return res.json({ success: true, configs });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

router.put("/config/:key", requireCertPermission("config:manage"), async (req, res) => {
  try {
    const updated = await updateConfig(
      req.params.key,
      req.body?.value,
      req.certUser.username,
      req.body?.description
    );
    await recordCertAudit({
      user: req.certUser,
      category: "CONFIG",
      action: "UPDATE_CONFIG",
      summary: `Updated certification configuration "${req.params.key}"`,
      targetType: "CertConfig",
      targetId: req.params.key,
      req,
    });
    return res.json({ success: true, config: updated });
  } catch (err) {
    return res.status(400).json({ success: false, error: err.message });
  }
});

/* -------------------- Audit Logs -------------------- */
router.get("/audit-logs", requireCertPermission("audit:view"), async (req, res) => {
  try {
    const data = await listCertAuditLogs(req.query || {});
    return res.json({ success: true, ...data });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

module.exports = router;
