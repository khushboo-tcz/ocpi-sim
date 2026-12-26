const crypto = require("node:crypto");
const PDFDocument = require("pdfkit");
const ExcelJS = require("exceljs");
const CertReport = require("../models/CertReport");
const CertProject = require("../models/CertProject");
const { getProjectTestMatrix } = require("./certExecutionService");
const { getConfigValue } = require("./certConfigService");
const { maskHeaders, maskObject } = require("../utils/maskingUtil");

function makeReportId() {
  return `RPT-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(2).toString("hex").toUpperCase()}`;
}

function makeCertificateNumber(assessmentId, versionNumber) {
  const clean = String(assessmentId || "CERT").replace(/[^A-Z0-9-]/gi, "");
  return `${clean}-V${versionNumber}`;
}

async function generateReportDraft({ projectDoc, user, remarks = "" }) {
  const [matrixData, settings] = await Promise.all([
    getProjectTestMatrix(projectDoc),
    getConfigValue("platform_settings", {}),
  ]);

  const { matrix, score } = matrixData;
  const prev = await CertReport.findOne({ projectId: projectDoc._id })
    .sort({ versionNumber: -1 })
    .select("versionNumber")
    .lean();
  const versionNumber = (prev?.versionNumber || 0) + 1;

  const detailedResults = matrix.map((m) => {
    const ex = m.latestExecution;
    return {
      testCaseId: m.testCase.testCaseId,
      module: m.testCase.module,
      title: m.testCase.title,
      objective: m.testCase.objective,
      category: m.testCase.category,
      priority: m.testCase.priority,
      severity: m.severity,
      specReference: m.testCase.specReference,
      executionType: m.testCase.executionType,
      status: m.status,
      isBreaking: Boolean(ex?.isBreaking),
      expectedResult: m.testCase.expectedResult,
      actualSummary: ex?.actualSummary || "Not executed",
      httpStatus: ex?.response?.httpStatus ?? null,
      ocpiStatus: ex?.response?.ocpiStatus ?? null,
      durationMs: ex?.durationMs ?? null,
      requestSummary: ex?.request
        ? {
            method: ex.request.method,
            url: ex.request.url,
            headers: maskHeaders(ex.request.headers || {}),
          }
        : null,
      responseSummary: ex?.response
        ? {
            httpStatus: ex.response.httpStatus,
            ocpiStatus: ex.response.ocpiStatus,
            ocpiStatusMessage: ex.response.ocpiStatusMessage,
            headers: maskHeaders(ex.response.headers || {}),
            body: maskObject(ex.response.body),
          }
        : null,
      findings: ex?.findings || null,
      validationResults: ex?.validationResults || [],
      remarks: ex?.remarks || "",
      executedBy: ex?.executedByName || ex?.executedBy || "",
      executedAt: ex?.executedAt || null,
    };
  });

  const critical = [];
  const high = [];
  const medium = [];
  const low = [];
  const acceptedWarnings = [];
  const adviceSet = new Set();

  for (const r of detailedResults) {
    if (Array.isArray(r.findings?.advice)) {
      r.findings.advice.forEach((a) => a && adviceSet.add(a));
    }
    // Always include individually waived/ignored FAIL & WARN checks in reports — even when test case is PASS!
    for (const v of r.validationResults || []) {
      if ((v.status === "WARN" || v.status === "FAIL") && v.ignored) {
        acceptedWarnings.push({
          testCaseId: r.testCaseId,
          module: r.module,
          title: r.title,
          testStatus: r.status,
          originalStatus: v.status,
          rule: v.rule,
          message: v.message,
          ignoredBy: v.ignoredBy || "Engineer",
          ignoredAt: v.ignoredAt || null,
          ignoredReason: v.ignoredReason || "",
        });
      }
    }
    if (r.status === "FAIL" || r.status === "WARNING") {
      const finding = {
        testCaseId: r.testCaseId,
        module: r.module,
        title: r.title,
        status: r.status,
        severity: r.severity,
        isBreaking: r.isBreaking,
        specReference: r.specReference,
        expected: r.findings?.expected || r.expectedResult,
        actual: r.findings?.actual || r.actualSummary,
        whyFailed: r.findings?.whyFailed || "",
        rootCause: r.findings?.rootCause || "",
        impact: r.findings?.impact || "",
        recommendation: r.findings?.recommendation || "",
        retestSteps: r.findings?.retestSteps || "",
      };
      if (r.severity === "CRITICAL") critical.push(finding);
      else if (r.severity === "HIGH") high.push(finding);
      else if (r.severity === "MEDIUM") medium.push(finding);
      else low.push(finding);
    }
  }

  const executiveSummary = {
    assessmentId: projectDoc.assessmentId,
    companyName: projectDoc.clientInfo.companyName,
    clientIdentifier: projectDoc.clientInfo.clientIdentifier,
    assessmentName: projectDoc.clientInfo.assessmentName,
    contactName: projectDoc.clientInfo.contactName,
    contactEmail: projectDoc.clientInfo.contactEmail,
    ocpiVersion: projectDoc.ocpiConfig.version,
    role: projectDoc.ocpiConfig.role,
    countryCode: projectDoc.ocpiConfig.countryCode,
    partyId: projectDoc.ocpiConfig.partyId,
    environment: projectDoc.ocpiConfig.environment,
    baseUrl: projectDoc.ocpiConfig.baseUrl,
    assessmentStartDate: projectDoc.dates?.startDate || projectDoc.createdAt,
    generatedAt: new Date().toISOString(),
    overallDecision: score.recommendedDecision,
    targetLevel: projectDoc.targetCertificationLevel || "LEVEL_1",
    achievedLevel: score.achievedLevel || "NONE",
    compliancePct: score.overall.compliancePct,
    executionCoveragePct: score.overall.executionCoveragePct,
  };

  const report = await CertReport.create({
    reportId: makeReportId(),
    certificateNumber: makeCertificateNumber(projectDoc.assessmentId, versionNumber),
    projectId: projectDoc._id,
    assessmentId: projectDoc.assessmentId,
    versionNumber,
    title: `OCPI ${projectDoc.ocpiConfig.version} Certification Report — ${projectDoc.clientInfo.companyName}`,
    status: "DRAFT",
    decision: score.recommendedDecision,
    decisionReasons: score.decisionReasons,
    targetLevel: projectDoc.targetCertificationLevel || "LEVEL_1",
    achievedLevel: score.achievedLevel || "NONE",
    levelBreakdown: score.levels || [],
    issuerName: settings?.issuerName || "ChargeRoam CertLab",
    executiveSummary,
    scoringSnapshot: score,
    moduleAnalysis: score.modules,
    detailedResults,
    technicalFindings: {
      critical,
      high,
      medium,
      low,
      acceptedWarnings,
      advice: [...adviceSet],
    },
    approvalHistory: [
      {
        action: "GENERATED",
        status: "DRAFT",
        decision: score.recommendedDecision,
        byUserId: user?.id || "SYSTEM",
        byUsername: user?.username || "system",
        byRole: user?.role || "SYSTEM",
        comment: remarks || "Initial draft report generated from latest test execution results.",
        timestamp: new Date(),
      },
    ],
    generatedBy: user?.id || "SYSTEM",
    generatedByName: user?.displayName || user?.username || "System",
    remarks: String(remarks || ""),
  });

  return report.toObject();
}

async function transitionReportStatus(reportId, { action, decision, comment, user }) {
  const report = await CertReport.findOne({ reportId });
  if (!report) throw new Error("Report not found.");

  if (action === "SUBMIT") {
    report.status = "PENDING_APPROVAL";
  } else if (action === "APPROVE") {
    report.status = "APPROVED";
    if (decision) report.decision = decision;
    report.approvedBy = user?.id || "ADMIN";
    report.approvedByName = user?.displayName || user?.username || "Admin";
    report.approvedAt = new Date();
    // Reflect approved decision on parent project
    await CertProject.findByIdAndUpdate(report.projectId, {
      $set: {
        status:
          report.decision === "CERTIFIED" ||
          report.decision === "CERTIFIED_WITH_OBSERVATIONS" ||
          report.decision === "NOT_CERTIFIED"
            ? report.decision
            : "COMPLETED",
        "dates.completedAt": new Date(),
      },
    });
  } else if (action === "REJECT") {
    report.status = "REJECTED";
  }

  report.approvalHistory.push({
    action,
    status: report.status,
    decision: report.decision,
    byUserId: user?.id || "SYSTEM",
    byUsername: user?.username || "system",
    byRole: user?.role || "SYSTEM",
    comment: String(comment || ""),
    timestamp: new Date(),
  });

  await report.save();
  return report.toObject();
}

function decisionColor(decision) {
  if (decision === "CERTIFIED") return "#059669";
  if (decision === "CERTIFIED_WITH_OBSERVATIONS") return "#d97706";
  if (decision === "NOT_CERTIFIED") return "#dc2626";
  return "#475569";
}

function renderReportPdfBuffer(report) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: "A4", margin: 45, bufferPages: true });
    const chunks = [];
    doc.on("data", (c) => chunks.push(c));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);

    const ex = report.executiveSummary || {};
    const ov = report.scoringSnapshot?.overall || {};
    const dColor = decisionColor(report.decision);

    // Header banner
    doc.rect(0, 0, doc.page.width, 96).fill("#0f172a");
    doc.fillColor("#38bdf8").fontSize(10).font("Helvetica-Bold").text(report.issuerName || "OCPI Certification Lab", 45, 24);
    doc.fillColor("#ffffff").fontSize(20).font("Helvetica-Bold").text("OCPI 2.2.1 Compliance & Certification Report", 45, 42);
    doc.fillColor("#cbd5e1").fontSize(10).font("Helvetica").text(`Certificate No: ${report.certificateNumber}   |   Report v${report.versionNumber}   |   Status: ${report.status}`, 45, 70);

    // Decision badge box
    doc.y = 114;
    doc.roundedRect(45, doc.y, doc.page.width - 90, 52, 6).fillAndStroke("#f8fafc", dColor);
    doc.fillColor(dColor).fontSize(15).font("Helvetica-Bold").text(`DECISION: ${String(report.decision || "").replace(/_/g, " ")}`, 60, doc.y + 10);
    doc.fillColor("#334155").fontSize(9.5).font("Helvetica").text(`Compliance Score: ${ov.compliancePct ?? 0}%   |   Achieved Level: ${String(report.achievedLevel || "NONE").replace(/_/g, " ")} (Target: ${String(report.targetLevel || "LEVEL_1").replace(/_/g, " ")})   |   Breaking: ${ov.criticalIssues ?? 0}`, 60, doc.y + 4);
    doc.y += 28;

    // Section 1: Executive Summary
    const sectionHeader = (title) => {
      if (doc.y > doc.page.height - 120) doc.addPage();
      doc.moveDown(0.8);
      doc.fillColor("#0f172a").fontSize(13).font("Helvetica-Bold").text(title);
      doc.moveTo(45, doc.y + 2).lineTo(doc.page.width - 45, doc.y + 2).strokeColor("#cbd5e1").stroke();
      doc.moveDown(0.5);
    };

    sectionHeader("1. Executive Summary");
    doc.fontSize(9.5).font("Helvetica").fillColor("#1e293b");
    const summaryPairs = [
      ["Client Company", ex.companyName || "-"],
      ["Assessment Name", ex.assessmentName || "-"],
      ["Assessment ID", ex.assessmentId || "-"],
      ["OCPI Version / Role", `OCPI ${ex.ocpiVersion || "2.2.1"} · ${ex.role || "-"}`],
      ["Country / Party ID", `${ex.countryCode || "-"} / ${ex.partyId || "-"}`],
      ["Environment", ex.environment || "-"],
      ["Base URL", ex.baseUrl || "-"],
      ["Contact", `${ex.contactName || "-"} (${ex.contactEmail || "-"})`],
      ["Generated At", new Date(ex.generatedAt || report.createdAt).toUTCString()],
    ];
    for (const [k, v] of summaryPairs) {
      doc.font("Helvetica-Bold").text(`${k}: `, { continued: true }).font("Helvetica").text(String(v));
    }

    // Section 2: Compliance Overview
    sectionHeader("2. Compliance Overview");
    doc.fontSize(9.5).font("Helvetica").fillColor("#1e293b");
    doc.text(`Total Applicable: ${ov.applicable ?? 0}   |   Executed: ${ov.executed ?? 0}   |   Not Applicable: ${ov.notApplicable ?? 0}`);
    doc.text(`PASS: ${ov.pass ?? 0}   |   FAIL: ${ov.fail ?? 0}   |   WARNING: ${ov.warning ?? 0}   |   BLOCKED: ${ov.blocked ?? 0}   |   NOT EXECUTED: ${ov.notExecuted ?? 0}`);
    doc.moveDown(0.25);
    doc.fontSize(8.5).fillColor("#475569").text(`Scoring Formula: ${report.scoringSnapshot?.methodology?.formula || ""}`);
    if (Array.isArray(report.decisionReasons) && report.decisionReasons.length) {
      doc.moveDown(0.25).fillColor("#334155").fontSize(9);
      report.decisionReasons.forEach((r) => doc.text(`• ${r}`));
    }

    // Section 3: Module-wise Analysis (properly aligned table with explicit X/Y columns)
    sectionHeader("3. Module-wise Compliance Analysis");
    const tableX = 45;
    const tableW = doc.page.width - 90; // 505.28pt on A4
    const cols = [
      { key: "module", label: "Module", width: 155, align: "left" },
      { key: "applicable", label: "App.", width: 38, align: "right" },
      { key: "executed", label: "Exec.", width: 38, align: "right" },
      { key: "pass", label: "Pass", width: 38, align: "right" },
      { key: "fail", label: "Fail", width: 38, align: "right" },
      { key: "warning", label: "Warn", width: 38, align: "right" },
      { key: "blocked", label: "Blk.", width: 38, align: "right" },
      { key: "notApplicable", label: "N/A", width: 36, align: "right" },
      { key: "criticalIssues", label: "Crit.", width: 36, align: "right" },
      { key: "compliancePct", label: "Score %", width: 50, align: "right" },
    ];
    let colX = tableX;
    for (const c of cols) {
      c.x = colX;
      colX += c.width;
    }

    const drawModuleHeader = (y) => {
      doc.rect(tableX, y, tableW, 20).fill("#0f172a");
      doc.font("Helvetica-Bold").fontSize(8).fillColor("#ffffff");
      for (const c of cols) {
        doc.text(c.label, c.x + 4, y + 6, { width: c.width - 8, align: c.align, lineBreak: false });
      }
      return y + 20;
    };

    let rowY = drawModuleHeader(doc.y);
    const modRows = report.moduleAnalysis || [];
    modRows.forEach((m, idx) => {
      if (rowY > doc.page.height - 75) {
        doc.addPage();
        rowY = drawModuleHeader(45);
      }
      const rowH = 19;
      doc.rect(tableX, rowY, tableW, rowH).fill(idx % 2 === 1 ? "#f8fafc" : "#ffffff");
      doc.moveTo(tableX, rowY + rowH).lineTo(tableX + tableW, rowY + rowH).strokeColor("#e2e8f0").lineWidth(0.5).stroke();

      doc.fontSize(8.2);
      for (const c of cols) {
        let val = m[c.key] ?? 0;
        let color = "#1e293b";
        let fontName = "Helvetica";
        if (c.key === "module") {
          fontName = "Helvetica-Bold";
          val = String(val);
        } else if (c.key === "compliancePct") {
          fontName = "Helvetica-Bold";
          const pct = Number(val) || 0;
          color = pct >= 95 ? "#059669" : pct >= 80 ? "#b45309" : "#dc2626";
          val = `${pct}%`;
        } else if (c.key === "pass" && Number(val) > 0) {
          color = "#059669";
        } else if (c.key === "fail" && Number(val) > 0) {
          color = "#dc2626";
        } else if (c.key === "warning" && Number(val) > 0) {
          color = "#d97706";
        } else if (c.key === "criticalIssues" && Number(val) > 0) {
          fontName = "Helvetica-Bold";
          color = "#dc2626";
        }
        doc.font(fontName).fillColor(color).text(String(val), c.x + 4, rowY + 5, {
          width: c.width - 8,
          align: c.align,
          lineBreak: false,
        });
      }
      rowY += rowH;
    });

    // Total summary row
    if (modRows.length) {
      const totalRowH = 20;
      if (rowY > doc.page.height - 65) {
        doc.addPage();
        rowY = 45;
      }
      doc.rect(tableX, rowY, tableW, totalRowH).fill("#e2e8f0");
      const totalVals = {
        module: "TOTAL",
        applicable: ov.applicable ?? 0,
        executed: ov.executed ?? 0,
        pass: ov.pass ?? 0,
        fail: ov.fail ?? 0,
        warning: ov.warning ?? 0,
        blocked: ov.blocked ?? 0,
        notApplicable: ov.notApplicable ?? 0,
        criticalIssues: ov.criticalIssues ?? 0,
        compliancePct: `${ov.compliancePct ?? 0}%`,
      };
      doc.font("Helvetica-Bold").fontSize(8.3).fillColor("#0f172a");
      for (const c of cols) {
        doc.text(String(totalVals[c.key]), c.x + 4, rowY + 6, {
          width: c.width - 8,
          align: c.align,
          lineBreak: false,
        });
      }
      rowY += totalRowH;
    }
    doc.x = 45;
    doc.y = rowY + 10;

    // Section 4: Technical Findings & Breaking Issues
    sectionHeader("4. Breaking Issues, Root Cause Analysis & Recommendations");
    const findingsList = [
      ...(report.technicalFindings?.critical || []),
      ...(report.technicalFindings?.high || []),
      ...(report.technicalFindings?.medium || []),
      ...(report.technicalFindings?.low || []),
    ];
    if (!findingsList.length) {
      doc.fontSize(9.5).fillColor("#059669").text("No failed or warning findings recorded in this assessment.");
    } else {
      for (const f of findingsList.slice(0, 80)) {
        if (doc.y > doc.page.height - 105) doc.addPage();
        doc.font("Helvetica-Bold").fontSize(9).fillColor(f.severity === "CRITICAL" ? "#dc2626" : f.severity === "HIGH" ? "#b45309" : "#334155")
          .text(`[${f.severity}${f.isBreaking ? " · BREAKING" : ""}] ${f.testCaseId} — ${f.title}`);
        doc.font("Helvetica").fontSize(8.2).fillColor("#334155");
        if (f.whyFailed) doc.text(`Issue: ${f.whyFailed}`);
        if (f.rootCause) doc.text(`Root Cause: ${f.rootCause}`);
        if (f.recommendation) doc.text(`Recommendation: ${f.recommendation}`);
        doc.moveDown(0.35);
      }
    }

    // Accepted / Ignored Warnings (documented even when test case is PASS)
    if (report.technicalFindings?.acceptedWarnings?.length) {
      sectionHeader("4b. Accepted / Waived Checks (Documented in Report)");
      doc.fontSize(8.3).font("Helvetica").fillColor("#92400e");
      for (const w of report.technicalFindings.acceptedWarnings) {
        if (doc.y > doc.page.height - 70) doc.addPage();
        doc.font("Helvetica-Bold").text(`[WAIVED ${w.originalStatus || "WARN"} · Test: ${w.testStatus}] ${w.testCaseId} — ${w.rule}`);
        doc.font("Helvetica").fillColor("#334155").text(`Detail: ${w.message}`);
        doc.text(`Accepted by: ${w.ignoredBy}${w.ignoredReason ? ` — Reason: "${w.ignoredReason}"` : ""}`);
        doc.fillColor("#92400e").moveDown(0.3);
      }
    }

    // General Advice
    if (report.technicalFindings?.advice?.length) {
      sectionHeader("5. Improvement Advice & Best Practices");
      doc.fontSize(8.8).font("Helvetica").fillColor("#1e293b");
      report.technicalFindings.advice.forEach((a) => {
        if (doc.y > doc.page.height - 60) doc.addPage();
        doc.text(`• ${a}`);
      });
    }

    // Section 6: Approval History
    sectionHeader("6. Detailed Test Case Summary & Approval Sign-Off");
    doc.fontSize(8).font("Helvetica").fillColor("#1e293b");
    for (const tc of report.detailedResults || []) {
      if (doc.y > doc.page.height - 55) doc.addPage();
      doc.text(`${tc.testCaseId} [${tc.status}] (${tc.priority}/${tc.severity}) — ${tc.module}: ${tc.title} | ${tc.actualSummary}`);
    }

    doc.moveDown(0.8);
    if (doc.y > doc.page.height - 90) doc.addPage();
    doc.font("Helvetica-Bold").fontSize(9.5).fillColor("#0f172a").text("Approval History");
    doc.font("Helvetica").fontSize(8.5).fillColor("#334155");
    for (const h of report.approvalHistory || []) {
      doc.text(`• ${h.action} (${h.status}) — Decision: ${h.decision} — By: ${h.byUsername} (${h.byRole}) — ${new Date(h.timestamp).toUTCString()}${h.comment ? ` — "${h.comment}"` : ""}`);
    }

    // Footer note on all pages
    const range = doc.bufferedPageRange();
    for (let i = range.start; i < range.start + range.count; i++) {
      doc.switchToPage(i);
      doc.fontSize(7.5).fillColor("#64748b").text(
        `Confidential · All authorization headers and client OCPI credentials are masked. Page ${i + 1} of ${range.count}`,
        45,
        doc.page.height - 28,
        { align: "center", width: doc.page.width - 90 }
      );
    }

    doc.end();
  });
}

async function renderReportExcelBuffer(report) {
  const wb = new ExcelJS.Workbook();
  wb.creator = report.issuerName || "ChargeRoam CertLab";
  wb.created = new Date();

  const headerStyle = {
    font: { bold: true, color: { argb: "FFFFFFFF" } },
    fill: { type: "pattern", pattern: "solid", fgColor: { argb: "FF0F172A" } },
  };

  // Sheet 1: Executive Summary
  const s1 = wb.addWorksheet("Executive Summary");
  s1.columns = [{ header: "Field", key: "field", width: 32 }, { header: "Value", key: "value", width: 64 }];
  s1.getRow(1).eachCell((c) => Object.assign(c, headerStyle));
  const ex = report.executiveSummary || {};
  const ov = report.scoringSnapshot?.overall || {};
  const rows = [
    ["Certificate Number", report.certificateNumber],
    ["Report ID", report.reportId],
    ["Version", `v${report.versionNumber}`],
    ["Approval Status", report.status],
    ["Certification Decision", report.decision],
    ["Target Certification Level", report.targetLevel || "LEVEL_1"],
    ["Achieved Certification Level", report.achievedLevel || "NONE"],
    ["Company Name", ex.companyName],
    ["Assessment ID", ex.assessmentId],
    ["Assessment Name", ex.assessmentName],
    ["OCPI Version", ex.ocpiVersion],
    ["Role Under Test", ex.role],
    ["Country Code / Party ID", `${ex.countryCode} / ${ex.partyId}`],
    ["Environment", ex.environment],
    ["Base URL", ex.baseUrl],
    ["Overall Compliance %", `${ov.compliancePct ?? 0}%`],
    ["Execution Coverage %", `${ov.executionCoveragePct ?? 0}%`],
    ["Applicable / Executed", `${ov.applicable ?? 0} / ${ov.executed ?? 0}`],
    ["Pass / Fail / Warning / Blocked / N/A", `${ov.pass ?? 0} / ${ov.fail ?? 0} / ${ov.warning ?? 0} / ${ov.blocked ?? 0} / ${ov.notApplicable ?? 0}`],
    ["Critical (Breaking) Issues", ov.criticalIssues ?? 0],
    ["Scoring Formula", report.scoringSnapshot?.methodology?.formula || ""],
    ["Decision Reasons", (report.decisionReasons || []).join("; ")],
  ];
  rows.forEach(([field, value]) => s1.addRow({ field, value }));

  // Sheet 2: Module Compliance
  const s2 = wb.addWorksheet("Module Compliance");
  s2.columns = [
    { header: "Module", key: "module", width: 26 },
    { header: "Applicable", key: "applicable", width: 12 },
    { header: "Executed", key: "executed", width: 12 },
    { header: "Pass", key: "pass", width: 10 },
    { header: "Fail", key: "fail", width: 10 },
    { header: "Warning", key: "warning", width: 10 },
    { header: "Blocked", key: "blocked", width: 10 },
    { header: "N/A", key: "notApplicable", width: 10 },
    { header: "Critical", key: "criticalIssues", width: 10 },
    { header: "High", key: "highIssues", width: 10 },
    { header: "Compliance %", key: "compliancePct", width: 14 },
  ];
  s2.getRow(1).eachCell((c) => Object.assign(c, headerStyle));
  (report.moduleAnalysis || []).forEach((m) => s2.addRow(m));

  // Sheet 3: Detailed Test Cases
  const s3 = wb.addWorksheet("Detailed Test Cases");
  s3.columns = [
    { header: "Test ID", key: "testCaseId", width: 16 },
    { header: "Module", key: "module", width: 22 },
    { header: "Title", key: "title", width: 38 },
    { header: "Category", key: "category", width: 14 },
    { header: "Priority", key: "priority", width: 10 },
    { header: "Severity", key: "severity", width: 12 },
    { header: "Status", key: "status", width: 16 },
    { header: "Breaking?", key: "isBreaking", width: 10 },
    { header: "HTTP", key: "httpStatus", width: 10 },
    { header: "OCPI", key: "ocpiStatus", width: 10 },
    { header: "Duration (ms)", key: "durationMs", width: 14 },
    { header: "Expected Result", key: "expectedResult", width: 42 },
    { header: "Actual Summary", key: "actualSummary", width: 36 },
    { header: "Spec Reference", key: "specReference", width: 28 },
    { header: "Remarks", key: "remarks", width: 32 },
  ];
  s3.getRow(1).eachCell((c) => Object.assign(c, headerStyle));
  (report.detailedResults || []).forEach((r) => s3.addRow({ ...r, isBreaking: r.isBreaking ? "YES" : "NO" }));

  // Sheet 4: Findings & RCA
  const s4 = wb.addWorksheet("Findings & RCA");
  s4.columns = [
    { header: "Severity", key: "severity", width: 12 },
    { header: "Breaking", key: "isBreaking", width: 10 },
    { header: "Test ID", key: "testCaseId", width: 16 },
    { header: "Module", key: "module", width: 20 },
    { header: "Title", key: "title", width: 34 },
    { header: "Why Failed", key: "whyFailed", width: 40 },
    { header: "Root Cause", key: "rootCause", width: 40 },
    { header: "Impact", key: "impact", width: 34 },
    { header: "Recommendation", key: "recommendation", width: 42 },
    { header: "Retest Steps", key: "retestSteps", width: 36 },
  ];
  s4.getRow(1).eachCell((c) => Object.assign(c, headerStyle));
  const allFindings = [
    ...(report.technicalFindings?.critical || []),
    ...(report.technicalFindings?.high || []),
    ...(report.technicalFindings?.medium || []),
    ...(report.technicalFindings?.low || []),
  ];
  allFindings.forEach((f) => s4.addRow({ ...f, isBreaking: f.isBreaking ? "YES" : "NO" }));

  // Sheet 5: Advice & Approval History
  const s5 = wb.addWorksheet("Advice & Approvals");
  s5.columns = [{ header: "Type", key: "type", width: 18 }, { header: "Details", key: "details", width: 80 }];
  s5.getRow(1).eachCell((c) => Object.assign(c, headerStyle));
  (report.technicalFindings?.acceptedWarnings || []).forEach((w) =>
    s5.addRow({
      type: `Waived ${w.originalStatus || "WARN"}`,
      details: `${w.testCaseId} [${w.testStatus}] — ${w.rule}: ${w.message} (Accepted by: ${w.ignoredBy}${w.ignoredReason ? ` | Reason: ${w.ignoredReason}` : ""})`,
    })
  );
  (report.technicalFindings?.advice || []).forEach((a) => s5.addRow({ type: "Advice", details: a }));
  (report.approvalHistory || []).forEach((h) =>
    s5.addRow({
      type: `Approval: ${h.action}`,
      details: `${h.status} | Decision: ${h.decision} | By: ${h.byUsername} (${h.byRole}) | ${new Date(h.timestamp).toUTCString()} | ${h.comment || ""}`,
    })
  );

  return wb.xlsx.writeBuffer();
}

function mdCell(val) {
  return String(val ?? "")
    .replace(/\r?\n/g, " ")
    .replace(/\|/g, "\\|")
    .trim();
}

function renderReportMarkdown(report) {
  const ex = report.executiveSummary || {};
  const ov = report.scoringSnapshot?.overall || {};
  const method = report.scoringSnapshot?.methodology || {};
  const lines = [];

  lines.push(`# OCPI ${ex.ocpiVersion || "2.2.1"} Compliance & Certification Report`);
  lines.push("");
  lines.push(`> **Issuer:** ${report.issuerName || "ChargeRoam CertLab"}  `);
  lines.push(`> **Certificate Number:** \`${report.certificateNumber || report.reportId}\`  `);
  lines.push(`> **Report ID:** \`${report.reportId}\` (v${report.versionNumber})  `);
  lines.push(`> **Approval Status:** \`${report.status}\`  `);
  lines.push(`> **Certification Decision:** **${String(report.decision || "").replace(/_/g, " ")}**  `);
  lines.push(`> **Target Level:** \`${report.targetLevel || "LEVEL_1"}\` · **Achieved Level:** **\`${report.achievedLevel || "NONE"}\`**`);
  lines.push("");

  if (Array.isArray(report.levelBreakdown) && report.levelBreakdown.length) {
    lines.push("### Certification Level Readiness");
    lines.push("");
    lines.push("| Level | Applicable | Executed | Pass | Fail | Critical | Score % | Status | Note |");
    lines.push("|---|---:|---:|---:|---:|---:|---:|---|---|");
    for (const lv of report.levelBreakdown) {
      lines.push(`| ${mdCell(lv.label)} | ${lv.applicable} | ${lv.executed} | ${lv.pass} | ${lv.fail} | ${lv.criticalIssues} | ${lv.compliancePct}% | **${lv.status}** | ${mdCell(lv.note || "")} |`);
    }
    lines.push("");
  }

  lines.push("## 1. Executive Summary");
  lines.push("");
  lines.push("| Field | Value |");
  lines.push("|---|---|");
  lines.push(`| Client Company | ${mdCell(ex.companyName || "-")} |`);
  lines.push(`| Client Identifier | ${mdCell(ex.clientIdentifier || "-")} |`);
  lines.push(`| Assessment Name | ${mdCell(ex.assessmentName || "-")} |`);
  lines.push(`| Assessment ID | \`${mdCell(ex.assessmentId || "-")}\` |`);
  lines.push(`| OCPI Version / Role | OCPI ${mdCell(ex.ocpiVersion || "2.2.1")} · ${mdCell(ex.role || "-")} |`);
  lines.push(`| Country Code / Party ID | ${mdCell(ex.countryCode || "-")} / ${mdCell(ex.partyId || "-")} |`);
  lines.push(`| Environment | ${mdCell(ex.environment || "-")} |`);
  lines.push(`| Base URL | ${mdCell(ex.baseUrl || "-")} |`);
  lines.push(`| Technical Contact | ${mdCell(`${ex.contactName || "-"} (${ex.contactEmail || "-"})`)} |`);
  lines.push(`| Generated At | ${new Date(ex.generatedAt || report.createdAt).toUTCString()} |`);
  lines.push("");

  lines.push("## 2. Compliance Overview");
  lines.push("");
  lines.push(`- **Overall Compliance Score:** **${ov.compliancePct ?? 0}%**`);
  lines.push(`- **Execution Coverage:** ${ov.executionCoveragePct ?? 0}% (${ov.executed ?? 0} / ${ov.applicable ?? 0} applicable)`);
  lines.push(`- **PASS:** ${ov.pass ?? 0} | **FAIL:** ${ov.fail ?? 0} | **WARNING:** ${ov.warning ?? 0} | **BLOCKED:** ${ov.blocked ?? 0} | **NOT EXECUTED:** ${ov.notExecuted ?? 0} | **N/A:** ${ov.notApplicable ?? 0}`);
  lines.push(`- **Severity Breakdown:** CRITICAL (Breaking): ${ov.criticalIssues ?? 0} · HIGH: ${ov.highIssues ?? 0} · MEDIUM: ${ov.mediumIssues ?? 0} · LOW: ${ov.lowIssues ?? 0}`);
  if (method.formula) {
    lines.push(`- **Scoring Formula:** \`${method.formula}\``);
  }
  if (Array.isArray(report.decisionReasons) && report.decisionReasons.length) {
    lines.push("");
    lines.push("### Decision Rationale");
    report.decisionReasons.forEach((r) => lines.push(`- ${r}`));
  }
  lines.push("");

  lines.push("## 3. Module-wise Compliance Analysis");
  lines.push("");
  lines.push("| Module | Applicable | Executed | Pass | Fail | Warning | Blocked | N/A | Critical | High | Score % |");
  lines.push("|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|");
  for (const m of report.moduleAnalysis || []) {
    lines.push(
      `| ${mdCell(m.module)} | ${m.applicable ?? 0} | ${m.executed ?? 0} | ${m.pass ?? 0} | ${m.fail ?? 0} | ${m.warning ?? 0} | ${m.blocked ?? 0} | ${m.notApplicable ?? 0} | ${m.criticalIssues ?? 0} | ${m.highIssues ?? 0} | **${m.compliancePct ?? 0}%** |`
    );
  }
  lines.push("");

  lines.push("## 4. Breaking Issues, Root Cause Analysis & Recommendations");
  lines.push("");
  const allFindings = [
    ...(report.technicalFindings?.critical || []),
    ...(report.technicalFindings?.high || []),
    ...(report.technicalFindings?.medium || []),
    ...(report.technicalFindings?.low || []),
  ];
  if (!allFindings.length) {
    lines.push("_No failed or warning findings were recorded in this assessment._");
  } else {
    for (const f of allFindings) {
      lines.push(`### [${f.severity}${f.isBreaking ? " · BREAKING" : ""}] \`${f.testCaseId}\` — ${f.title}`);
      lines.push(`- **Module:** ${f.module}`);
      lines.push(`- **Spec Reference:** ${f.specReference || "-"}`);
      if (f.expected) lines.push(`- **Expected:** ${f.expected}`);
      if (f.actual) lines.push(`- **Actual:** ${f.actual}`);
      if (f.whyFailed) lines.push(`- **What Failed:** ${f.whyFailed}`);
      if (f.rootCause) lines.push(`- **Root Cause:** ${f.rootCause}`);
      if (f.impact) lines.push(`- **Impact:** ${f.impact}`);
      if (f.recommendation) lines.push(`- **Recommendation:** ${f.recommendation}`);
      if (f.retestSteps) lines.push(`- **Retest Steps:** ${f.retestSteps}`);
      lines.push("");
    }
  }
  lines.push("");

  if (report.technicalFindings?.acceptedWarnings?.length) {
    lines.push("## 4b. Accepted / Waived Checks (Documented — Test Case Can Be PASS)");
    lines.push("");
    lines.push("| Test ID | Original | Test Status | Rule | Detail | Accepted By | Reason |");
    lines.push("|---|---|---|---|---|---|---|");
    for (const w of report.technicalFindings.acceptedWarnings) {
      lines.push(`| \`${mdCell(w.testCaseId)}\` | \`${mdCell(w.originalStatus || "WARN")}\` | **${mdCell(w.testStatus)}** | ${mdCell(w.rule)} | ${mdCell(w.message)} | ${mdCell(w.ignoredBy)} | ${mdCell(w.ignoredReason || "-")} |`);
    }
    lines.push("");
  }

  if (report.technicalFindings?.advice?.length) {
    lines.push("## 5. Improvement Advice & Best Practices");
    lines.push("");
    report.technicalFindings.advice.forEach((a) => lines.push(`- ${a}`));
    lines.push("");
  }

  lines.push("## 6. Detailed Test Case Matrix");
  lines.push("");
  lines.push("| Test ID | Module | Title | Priority | Severity | Status | Breaking | HTTP | OCPI | Duration (ms) | Actual Summary |");
  lines.push("|---|---|---|---|---|---|---|---:|---:|---:|---|");
  for (const r of report.detailedResults || []) {
    lines.push(
      `| \`${mdCell(r.testCaseId)}\` | ${mdCell(r.module)} | ${mdCell(r.title)} | ${mdCell(r.priority)} | ${mdCell(r.severity)} | **${mdCell(r.status)}** | ${r.isBreaking ? "YES" : "NO"} | ${r.httpStatus ?? "-"} | ${r.ocpiStatus ?? "-"} | ${r.durationMs ?? "-"} | ${mdCell(r.actualSummary)} |`
    );
  }
  lines.push("");

  lines.push("## 7. Approval History");
  lines.push("");
  if (Array.isArray(report.approvalHistory) && report.approvalHistory.length) {
    for (const h of report.approvalHistory) {
      lines.push(
        `- **${h.action}** (\`${h.status}\`) — Decision: \`${h.decision}\` — By: ${h.byUsername} (${h.byRole}) — ${new Date(h.timestamp).toUTCString()}${h.comment ? ` — _"${h.comment}"_` : ""}`
      );
    }
  } else {
    lines.push("_No approval events recorded yet._");
  }
  lines.push("");
  lines.push("---");
  lines.push("_Confidential · All authorization headers and client OCPI credentials are masked._");
  lines.push("");

  return Buffer.from(lines.join("\n"), "utf8");
}

module.exports = {
  generateReportDraft,
  transitionReportStatus,
  renderReportPdfBuffer,
  renderReportExcelBuffer,
  renderReportMarkdown,
};
