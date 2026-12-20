const CertExecution = require("../models/CertExecution");
const { SEVERITY_ORDER } = require("../utils/scoringUtil");

async function listProjectIssues({ projectId = null, severity = null, lifecycle = null, moduleName = null, breakingOnly = false } = {}) {
  const filter = {
    status: { $in: ["FAIL", "WARNING"] },
  };
  if (projectId) filter.projectId = projectId;
  if (severity) filter.severity = String(severity).toUpperCase();
  if (lifecycle) filter.issueLifecycle = String(lifecycle).toUpperCase();
  if (moduleName) filter.module = moduleName;
  if (breakingOnly) filter.isBreaking = true;

  const docs = await CertExecution.find(filter).sort({ executedAt: -1 }).lean();

  // Deduplicate to latest execution per (projectId, testCaseId)
  const latestMap = new Map();
  for (const d of docs) {
    const key = `${String(d.projectId)}:${d.testCaseId}`;
    if (!latestMap.has(key)) latestMap.set(key, d);
  }

  const issues = [...latestMap.values()].sort((a, b) => {
    const sa = SEVERITY_ORDER[a.severity] ?? 9;
    const sb = SEVERITY_ORDER[b.severity] ?? 9;
    if (sa !== sb) return sa - sb;
    return new Date(b.executedAt) - new Date(a.executedAt);
  });

  const summary = {
    total: issues.length,
    breaking: issues.filter((i) => i.isBreaking).length,
    critical: issues.filter((i) => i.severity === "CRITICAL").length,
    high: issues.filter((i) => i.severity === "HIGH").length,
    medium: issues.filter((i) => i.severity === "MEDIUM").length,
    low: issues.filter((i) => i.severity === "LOW").length,
    open: issues.filter((i) => i.issueLifecycle === "OPEN").length,
    resolved: issues.filter((i) => i.issueLifecycle === "RESOLVED").length,
  };

  return { issues, summary };
}

async function updateIssueLifecycle(executionId, { lifecycle, remarks, rootCause, recommendation }) {
  const allowed = ["OPEN", "ACKNOWLEDGED", "IN_REMEDIATION", "RESOLVED", "WONT_FIX"];
  const doc = await CertExecution.findOne({ executionId });
  if (!doc) throw new Error("Execution / issue record not found.");

  if (lifecycle && allowed.includes(lifecycle)) {
    doc.issueLifecycle = lifecycle;
  }
  if (remarks !== undefined) doc.remarks = String(remarks);
  if (rootCause !== undefined) doc.findings.rootCause = String(rootCause);
  if (recommendation !== undefined) doc.findings.recommendation = String(recommendation);

  await doc.save();
  return doc.toObject();
}

module.exports = {
  listProjectIssues,
  updateIssueLifecycle,
};
