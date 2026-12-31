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
    const MARGIN = 40;
    const doc = new PDFDocument({
      size: "A4",
      margins: { top: 44, bottom: 48, left: MARGIN, right: MARGIN },
      bufferPages: true,
      autoFirstPage: true,
    });
    const chunks = [];
    doc.on("data", (c) => chunks.push(c));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);

    const PAGE_W = doc.page.width;
    const PAGE_H = doc.page.height;
    const CONTENT_W = PAGE_W - MARGIN * 2; // 515.28pt on A4
    const BOTTOM_LIMIT = PAGE_H - 54;

    const ex = report.executiveSummary || {};
    const ov = report.scoringSnapshot?.overall || {};
    const dColor = decisionColor(report.decision);
    const certLabel = report.certificateNumber || report.reportId || "DRAFT";

    const statusStyle = (status) => {
      const s = String(status || "NOT_EXECUTED").toUpperCase();
      if (s === "PASS" || s === "ACHIEVED" || s === "CERTIFIED") return { bg: "#dcfce7", fg: "#166534", label: s === "NOT_APPLICABLE" ? "N/A" : s };
      if (s === "FAIL" || s === "NOT_CERTIFIED" || s === "CRITICAL") return { bg: "#fee2e2", fg: "#991b1b", label: s };
      if (s === "WARNING" || s === "CERTIFIED_WITH_OBSERVATIONS" || s === "HIGH" || s === "INCOMPLETE") return { bg: "#fef3c7", fg: "#92400e", label: s.replace(/_/g, " ") };
      if (s === "BLOCKED") return { bg: "#ede9fe", fg: "#5b21b6", label: "BLOCKED" };
      if (s === "ALIASED_TO_L1" || s === "PENDING_RULES" || s === "MEDIUM") return { bg: "#dbeafe", fg: "#1e40af", label: s === "ALIASED_TO_L1" ? "L2 = L1" : s === "PENDING_RULES" ? "PENDING" : "MEDIUM" };
      if (s === "BLOCKED_BY_PRIOR_LEVEL") return { bg: "#e2e8f0", fg: "#475569", label: "LOCKED" };
      if (s === "NOT_APPLICABLE") return { bg: "#e2e8f0", fg: "#475569", label: "N/A" };
      return { bg: "#f1f5f9", fg: "#475569", label: s === "NOT_EXECUTED" ? "PENDING" : s.replace(/_/g, " ") };
    };

    const drawTextCell = (text, x, y, w, opts = {}) => {
      doc.text(String(text ?? ""), x, y, { width: w, lineGap: 1.5, ...opts });
    };

    let y = 0;
    const ensureSpace = (needed, afterPageBreak = null) => {
      if (y + needed > BOTTOM_LIMIT) {
        doc.addPage();
        y = 50; // leave room for subtle running header drawn at the end
        if (typeof afterPageBreak === "function") afterPageBreak();
      }
    };

    const sectionHeader = (num, title, minFollowSpace = 72) => {
      ensureSpace(34 + minFollowSpace);
      y += 14;
      doc.rect(MARGIN, y + 2, 4, 15).fill("#0d9488");
      doc.font("Helvetica-Bold").fontSize(12).fillColor("#0f172a");
      doc.text(`${num}. ${title}`, MARGIN + 10, y + 1, { width: CONTENT_W - 10, lineBreak: false });
      y += 21;
      doc.moveTo(MARGIN, y).lineTo(MARGIN + CONTENT_W, y).strokeColor("#cbd5e1").lineWidth(0.75).stroke();
      y += 10;
    };

    // ==================== COVER HEADER BANNER ====================
    doc.rect(0, 0, PAGE_W, 92).fill("#0f172a");
    doc.rect(0, 92, PAGE_W, 4).fill("#0d9488");
    doc.fillColor("#5eead4").fontSize(9.5).font("Helvetica-Bold")
      .text(String(report.issuerName || "ChargeRoam CertLab").toUpperCase(), MARGIN, 22, { lineBreak: false });
    doc.fillColor("#ffffff").fontSize(18.5).font("Helvetica-Bold")
      .text(`OCPI ${ex.ocpiVersion || "2.2.1"} Compliance & Certification Report`, MARGIN, 38, { width: CONTENT_W, lineBreak: false });
    doc.fillColor("#cbd5e1").fontSize(9).font("Helvetica")
      .text(`Certificate No: ${certLabel}   •   Report v${report.versionNumber ?? 1}   •   Status: ${report.status || "DRAFT"}`, MARGIN, 66, { width: CONTENT_W, lineBreak: false });

    y = 112;

    // ==================== DECISION BANNER BOX ====================
    const decBoxH = 54;
    doc.roundedRect(MARGIN, y, CONTENT_W, decBoxH, 6).fillAndStroke("#f8fafc", dColor);
    doc.rect(MARGIN, y, 6, decBoxH).fill(dColor);
    doc.fillColor(dColor).fontSize(13.5).font("Helvetica-Bold")
      .text(`DECISION: ${String(report.decision || "PENDING").replace(/_/g, " ")}`, MARGIN + 18, y + 11, { width: CONTENT_W - 140, lineBreak: false });
    doc.fillColor("#334155").fontSize(8.8).font("Helvetica")
      .text(
        `Achieved Level: ${String(report.achievedLevel || "NONE").replace(/_/g, " ")}   |   Target: ${String(report.targetLevel || "LEVEL_1").replace(/_/g, " ")}   |   Breaking Issues: ${ov.criticalIssues ?? 0}`,
        MARGIN + 18,
        y + 32,
        { width: CONTENT_W - 140, lineBreak: false }
      );
    // Big score pill on the right
    const scoreW = 92;
    const scoreX = MARGIN + CONTENT_W - scoreW - 14;
    doc.roundedRect(scoreX, y + 10, scoreW, 34, 5).fill(dColor);
    doc.fillColor("#ffffff").fontSize(14).font("Helvetica-Bold")
      .text(`${ov.compliancePct ?? 0}%`, scoreX, y + 16, { width: scoreW, align: "center", lineBreak: false });
    doc.fillColor("#f1f5f9").fontSize(6.5).font("Helvetica-Bold")
      .text("COMPLIANCE", scoreX, y + 33, { width: scoreW, align: "center", lineBreak: false });
    y += decBoxH + 12;

    // ==================== KPI STAT CARDS ====================
    const kpis = [
      { label: "APPLICABLE", val: ov.applicable ?? 0, sub: `Executed: ${ov.executed ?? 0}`, color: "#0f172a" },
      { label: "PASSED", val: ov.pass ?? 0, sub: `Coverage: ${ov.executionCoveragePct ?? 0}%`, color: "#059669" },
      { label: "FAILED", val: ov.fail ?? 0, sub: `Critical: ${ov.criticalIssues ?? 0} • High: ${ov.highIssues ?? 0}`, color: "#dc2626" },
      { label: "WARNINGS", val: ov.warning ?? 0, sub: `Blocked: ${ov.blocked ?? 0} • N/A: ${ov.notApplicable ?? 0}`, color: "#d97706" },
    ];
    const cardGap = 8;
    const cardW = (CONTENT_W - cardGap * 3) / 4;
    const cardH = 48;
    kpis.forEach((k, i) => {
      const cx = MARGIN + i * (cardW + cardGap);
      doc.roundedRect(cx, y, cardW, cardH, 5).fillAndStroke("#ffffff", "#cbd5e1");
      doc.fillColor("#64748b").fontSize(7).font("Helvetica-Bold")
        .text(k.label, cx + 10, y + 7, { width: cardW - 20, lineBreak: false });
      doc.fillColor(k.color).fontSize(15).font("Helvetica-Bold")
        .text(String(k.val), cx + 10, y + 17, { width: cardW - 20, lineBreak: false });
      doc.fillColor("#64748b").fontSize(6.8).font("Helvetica")
        .text(k.sub, cx + 10, y + 35, { width: cardW - 20, lineBreak: false });
    });
    y += cardH + 6;

    // ==================== SECTION 1: EXECUTIVE SUMMARY ====================
    sectionHeader("1", "Executive Summary");
    const summaryRows = [
      ["Client Company", ex.companyName || "—", "Assessment ID", ex.assessmentId || "—"],
      ["Assessment Name", ex.assessmentName || "—", "Environment", ex.environment || "—"],
      ["OCPI Version / Role", `OCPI ${ex.ocpiVersion || "2.2.1"} • ${ex.role || "—"}`, "Country / Party ID", `${ex.countryCode || "—"} / ${ex.partyId || "—"}`],
      ["Technical Contact", `${ex.contactName || "—"} (${ex.contactEmail || "—"})`, "Generated At", new Date(ex.generatedAt || report.createdAt).toUTCString()],
      ["Base URL", ex.baseUrl || "—", "Client Identifier", ex.clientIdentifier || "—"],
    ];
    const lblW = 92;
    const valW = CONTENT_W / 2 - lblW;
    summaryRows.forEach(([l1, v1, l2, v2], idx) => {
      doc.font("Helvetica").fontSize(8.2);
      const h1 = doc.heightOfString(String(v1), { width: valW - 10 });
      const h2 = doc.heightOfString(String(v2), { width: valW - 10 });
      const rh = Math.max(20, Math.ceil(Math.max(h1, h2)) + 10);
      ensureSpace(rh);
      const rx1 = MARGIN;
      const rx2 = MARGIN + CONTENT_W / 2;
      doc.rect(rx1, y, lblW, rh).fillAndStroke("#f1f5f9", "#e2e8f0");
      doc.rect(rx1 + lblW, y, valW, rh).fillAndStroke(idx % 2 === 1 ? "#f8fafc" : "#ffffff", "#e2e8f0");
      doc.rect(rx2, y, lblW, rh).fillAndStroke("#f1f5f9", "#e2e8f0");
      doc.rect(rx2 + lblW, y, valW, rh).fillAndStroke(idx % 2 === 1 ? "#f8fafc" : "#ffffff", "#e2e8f0");

      doc.font("Helvetica-Bold").fontSize(7.8).fillColor("#475569");
      doc.text(l1, rx1 + 6, y + 6, { width: lblW - 10, lineBreak: false });
      doc.text(l2, rx2 + 6, y + 6, { width: lblW - 10, lineBreak: false });
      doc.font("Helvetica").fontSize(8).fillColor("#0f172a");
      drawTextCell(v1, rx1 + lblW + 6, y + 6, valW - 12);
      drawTextCell(v2, rx2 + lblW + 6, y + 6, valW - 12);
      y += rh;
    });

    // ==================== SECTION 2: COMPLIANCE & LEVEL READINESS ====================
    sectionHeader("2", "Compliance Overview & Certification Levels");
    const lvlList = Array.isArray(report.levelBreakdown) ? report.levelBreakdown : [];
    if (lvlList.length) {
      const lGap = 8;
      const lW = (CONTENT_W - lGap * (lvlList.length - 1)) / lvlList.length;
      const lH = 62;
      ensureSpace(lH + 10);
      lvlList.forEach((lv, i) => {
        const lx = MARGIN + i * (lW + lGap);
        const st = statusStyle(lv.achieved ? "ACHIEVED" : lv.status);
        doc.roundedRect(lx, y, lW, lH, 5).fillAndStroke("#ffffff", lv.achieved ? "#059669" : "#cbd5e1");
        doc.font("Helvetica-Bold").fontSize(7.5).fillColor("#334155")
          .text(String(lv.label || lv.level), lx + 8, y + 7, { width: lW - 16, lineBreak: false });
        doc.font("Helvetica-Bold").fontSize(13).fillColor(st.fg)
          .text(`${lv.compliancePct ?? 0}%`, lx + 8, y + 20, { width: 58, lineBreak: false });
        doc.roundedRect(lx + lW - 66, y + 21, 58, 14, 3).fill(st.bg);
        doc.font("Helvetica-Bold").fontSize(6.3).fillColor(st.fg)
          .text(st.label, lx + lW - 66, y + 25, { width: 58, align: "center", lineBreak: false });
        doc.font("Helvetica").fontSize(6.8).fillColor("#64748b")
          .text(String(lv.note || `${lv.pass ?? 0} pass • ${lv.fail ?? 0} fail • ${lv.applicable ?? 0} app.`), lx + 8, y + 40, { width: lW - 16, height: 19 });
      });
      y += lH + 10;
    }

    const formula = report.scoringSnapshot?.methodology?.formula || "";
    const reasons = Array.isArray(report.decisionReasons) ? report.decisionReasons : [];
    if (formula || reasons.length) {
      doc.font("Helvetica").fontSize(8);
      const rText = reasons.map((r) => `• ${r}`).join("\n");
      const rH = (formula ? 14 : 0) + (reasons.length ? doc.heightOfString(rText, { width: CONTENT_W - 20, lineGap: 2 }) + 6 : 0) + 12;
      ensureSpace(rH);
      doc.roundedRect(MARGIN, y, CONTENT_W, rH, 4).fillAndStroke("#f8fafc", "#e2e8f0");
      let innerY = y + 7;
      if (formula) {
        doc.font("Helvetica-Bold").fontSize(7.5).fillColor("#475569")
          .text("Scoring Formula:", MARGIN + 10, innerY, { width: 72, lineBreak: false });
        doc.font("Helvetica").fontSize(7.5).fillColor("#334155")
          .text(formula, MARGIN + 84, innerY, { width: CONTENT_W - 94, lineBreak: false });
        innerY += 14;
      }
      if (reasons.length) {
        doc.font("Helvetica").fontSize(8).fillColor("#1e293b")
          .text(rText, MARGIN + 10, innerY, { width: CONTENT_W - 20, lineGap: 2 });
      }
      y += rH + 4;
    }

    // ==================== SECTION 3: MODULE-WISE COMPLIANCE ANALYSIS ====================
    sectionHeader("3", "Module-wise Compliance Analysis");
    const mCols = [
      { key: "module", label: "Module", width: 155, align: "left" },
      { key: "applicable", label: "App.", width: 38, align: "right" },
      { key: "executed", label: "Exec.", width: 38, align: "right" },
      { key: "pass", label: "Pass", width: 38, align: "right" },
      { key: "fail", label: "Fail", width: 38, align: "right" },
      { key: "warning", label: "Warn", width: 38, align: "right" },
      { key: "blocked", label: "Blk.", width: 38, align: "right" },
      { key: "notApplicable", label: "N/A", width: 38, align: "right" },
      { key: "criticalIssues", label: "Crit.", width: 38, align: "right" },
      { key: "compliancePct", label: "Score %", width: 56.28, align: "right" },
    ];
    let colX = MARGIN;
    for (const c of mCols) { c.x = colX; colX += c.width; }

    const drawModuleHeader = () => {
      doc.rect(MARGIN, y, CONTENT_W, 21).fill("#0f172a");
      doc.font("Helvetica-Bold").fontSize(7.8).fillColor("#ffffff");
      for (const c of mCols) {
        doc.text(c.label, c.x + 5, y + 6.5, { width: c.width - 10, align: c.align, lineBreak: false });
      }
      y += 21;
    };

    ensureSpace(46);
    drawModuleHeader();
    const modRows = report.moduleAnalysis || [];
    modRows.forEach((m, idx) => {
      const rowH = 19;
      ensureSpace(rowH, drawModuleHeader);
      doc.rect(MARGIN, y, CONTENT_W, rowH).fill(idx % 2 === 1 ? "#f8fafc" : "#ffffff");
      doc.moveTo(MARGIN, y + rowH).lineTo(MARGIN + CONTENT_W, y + rowH).strokeColor("#e2e8f0").lineWidth(0.5).stroke();
      doc.fontSize(8);
      for (const c of mCols) {
        let val = m[c.key] ?? 0;
        let color = "#1e293b";
        let fontName = "Helvetica";
        if (c.key === "module") { fontName = "Helvetica-Bold"; val = String(val); }
        else if (c.key === "compliancePct") {
          fontName = "Helvetica-Bold";
          const pct = Number(val) || 0;
          color = pct >= 95 ? "#059669" : pct >= 80 ? "#b45309" : "#dc2626";
          val = `${pct}%`;
        } else if (c.key === "pass" && Number(val) > 0) color = "#059669";
        else if (c.key === "fail" && Number(val) > 0) color = "#dc2626";
        else if (c.key === "warning" && Number(val) > 0) color = "#d97706";
        else if (c.key === "criticalIssues" && Number(val) > 0) { fontName = "Helvetica-Bold"; color = "#dc2626"; }
        doc.font(fontName).fillColor(color).text(String(val), c.x + 5, y + 5.5, { width: c.width - 10, align: c.align, lineBreak: false });
      }
      y += rowH;
    });

    if (modRows.length) {
      ensureSpace(22);
      doc.rect(MARGIN, y, CONTENT_W, 21).fill("#e2e8f0");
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
      doc.font("Helvetica-Bold").fontSize(8.2).fillColor("#0f172a");
      for (const c of mCols) {
        doc.text(String(totalVals[c.key]), c.x + 5, y + 6.5, { width: c.width - 10, align: c.align, lineBreak: false });
      }
      y += 24;
    }

    // ==================== SECTION 4: BREAKING ISSUES & RCA ====================
    sectionHeader("4", "Breaking Issues, Root Cause Analysis & Recommendations", 105);
    const findingsList = [
      ...(report.technicalFindings?.critical || []),
      ...(report.technicalFindings?.high || []),
      ...(report.technicalFindings?.medium || []),
      ...(report.technicalFindings?.low || []),
    ];
    if (!findingsList.length) {
      doc.roundedRect(MARGIN, y, CONTENT_W, 28, 4).fillAndStroke("#ecfdf5", "#a7f3d0");
      doc.font("Helvetica-Bold").fontSize(9).fillColor("#065f46")
        .text("✓ No failed or warning findings recorded in this assessment.", MARGIN + 12, y + 9, { width: CONTENT_W - 24, lineBreak: false });
      y += 34;
    } else {
      for (const f of findingsList.slice(0, 80)) {
        const accent = f.severity === "CRITICAL" ? "#dc2626" : f.severity === "HIGH" ? "#d97706" : f.severity === "MEDIUM" ? "#2563eb" : "#64748b";
        const bodyLines = [];
        if (f.whyFailed) bodyLines.push(["Issue:", String(f.whyFailed)]);
        if (f.rootCause) bodyLines.push(["Root Cause:", String(f.rootCause)]);
        if (f.recommendation) bodyLines.push(["Recommendation:", String(f.recommendation)]);

        const fLblW = 78;
        const fTextW = CONTENT_W - 24;
        const fValW = fTextW - fLblW;
        doc.font("Helvetica-Bold").fontSize(8.5);
        const titleTxt = `[${f.severity}${f.isBreaking ? " • BREAKING" : ""}] ${f.testCaseId} — ${f.title}`;
        const titleH = doc.heightOfString(titleTxt, { width: fTextW, lineGap: 1.5 });

        doc.font("Helvetica").fontSize(7.8);
        const measured = bodyLines.map(([lbl, val]) => {
          const vh = doc.heightOfString(val, { width: fValW, lineGap: 1.5 });
          return { lbl, val, h: Math.max(11, Math.ceil(vh)) };
        });
        const bodyH = measured.reduce((sum, row) => sum + row.h + 4, 0);
        const cardHeight = Math.max(30, Math.ceil(titleH) + bodyH + 16);
        ensureSpace(cardHeight + 8);

        doc.roundedRect(MARGIN, y, CONTENT_W, cardHeight, 4).fillAndStroke("#ffffff", "#cbd5e1");
        doc.rect(MARGIN, y, 4, cardHeight).fill(accent);
        let iy = y + 7;
        doc.font("Helvetica-Bold").fontSize(8.5).fillColor(accent)
          .text(titleTxt, MARGIN + 12, iy, { width: fTextW, lineGap: 1.5 });
        iy += Math.ceil(titleH) + 5;
        for (const row of measured) {
          doc.font("Helvetica-Bold").fontSize(7.7).fillColor("#475569")
            .text(row.lbl, MARGIN + 12, iy, { width: fLblW - 6, lineBreak: false });
          doc.font("Helvetica").fontSize(7.8).fillColor("#1e293b")
            .text(row.val, MARGIN + 12 + fLblW, iy, { width: fValW, lineGap: 1.5 });
          iy += row.h + 4;
        }
        y += cardHeight + 8;
      }
    }

    // ==================== SECTION 4b: ACCEPTED / WAIVED CHECKS ====================
    if (report.technicalFindings?.acceptedWarnings?.length) {
      sectionHeader("4b", "Accepted / Waived Checks (Documented in Report)", 85);
      for (const w of report.technicalFindings.acceptedWarnings) {
        const textW = CONTENT_W - 26;
        const head = `[WAIVED ${w.originalStatus || "WARN"} • Test: ${w.testStatus}] ${w.testCaseId} — ${w.rule}`;
        const detailLine = `Detail: ${w.message}`;
        const accLine = `Accepted by: ${w.ignoredBy}${w.ignoredReason ? ` — Reason: "${w.ignoredReason}"` : ""}`;
        doc.font("Helvetica-Bold").fontSize(8.2);
        const hHead = doc.heightOfString(head, { width: textW, lineGap: 1.5 });
        doc.font("Helvetica").fontSize(7.7);
        const hDet = doc.heightOfString(detailLine, { width: textW, lineGap: 1.5 });
        const hAcc = doc.heightOfString(accLine, { width: textW, lineGap: 1.5 });
        const ch = hHead + hDet + hAcc + 18;
        ensureSpace(ch + 6);
        doc.roundedRect(MARGIN, y, CONTENT_W, ch, 4).fillAndStroke("#fffbeb", "#fcd34d");
        doc.rect(MARGIN, y, 4, ch).fill("#d97706");
        doc.font("Helvetica-Bold").fontSize(8.2).fillColor("#92400e").text(head, MARGIN + 12, y + 6, { width: textW, lineGap: 1.5 });
        doc.font("Helvetica").fontSize(7.7).fillColor("#334155").text(detailLine, MARGIN + 12, y + 8 + hHead, { width: textW, lineGap: 1.5 });
        doc.text(accLine, MARGIN + 12, y + 10 + hHead + hDet, { width: textW, lineGap: 1.5 });
        y += ch + 6;
      }
    }

    // ==================== SECTION 5: IMPROVEMENT ADVICE ====================
    if (report.technicalFindings?.advice?.length) {
      sectionHeader("5", "Improvement Advice & Best Practices");
      const adviceLines = report.technicalFindings.advice;
      for (const a of adviceLines) {
        doc.font("Helvetica").fontSize(8.2);
        const ah = doc.heightOfString(`• ${a}`, { width: CONTENT_W - 18, lineGap: 2 });
        ensureSpace(ah + 6);
        doc.fillColor("#0d9488").text("•", MARGIN + 4, y, { lineBreak: false });
        doc.fillColor("#1e293b").text(String(a), MARGIN + 14, y, { width: CONTENT_W - 18, lineGap: 2 });
        y += ah + 4;
      }
    }

    // ==================== SECTION 6: DETAILED TEST CASE RESULTS TABLE ====================
    sectionHeader("6", "Detailed Test Case Results", 80);
    const tcCols = [
      { key: "id", label: "Test ID", width: 68, align: "left" },
      { key: "module", label: "Module", width: 74, align: "left" },
      { key: "title", label: "Test Case Title", width: 158, align: "left" },
      { key: "prio", label: "Prio / Sev", width: 55, align: "center" },
      { key: "status", label: "Status", width: 58, align: "center" },
      { key: "summary", label: "Actual Result", width: 102.28, align: "left" },
    ];
    let tx = MARGIN;
    for (const c of tcCols) { c.x = tx; tx += c.width; }

    const drawTcHeader = () => {
      doc.rect(MARGIN, y, CONTENT_W, 20).fill("#0f172a");
      doc.font("Helvetica-Bold").fontSize(7.5).fillColor("#ffffff");
      for (const c of tcCols) {
        doc.text(c.label, c.x + 4, y + 6, { width: c.width - 8, align: c.align, lineBreak: false });
      }
      y += 20;
    };

    const details = report.detailedResults || [];
    if (!details.length) {
      doc.font("Helvetica").fontSize(8.5).fillColor("#64748b").text("No detailed test case records attached.", MARGIN, y);
      y += 16;
    } else {
      ensureSpace(46);
      drawTcHeader();
      details.forEach((tc, idx) => {
        const idTxt = String(tc.testCaseId || "");
        const modTxt = String(tc.module || "");
        const titleTxt = String(tc.title || "");
        const sevShortMap = { CRITICAL: "CRIT", HIGH: "HIGH", MEDIUM: "MED", LOW: "LOW", INFO: "INFO" };
        const sevKey = String(tc.severity || "HIGH").toUpperCase();
        const prioTxt = `${tc.priority || "P1"} / ${sevShortMap[sevKey] || sevKey.slice(0, 4)}`;
        const sumTxt = String(tc.actualSummary || "—").slice(0, 220);

        doc.font("Helvetica").fontSize(7.2);
        const hTitle = doc.heightOfString(titleTxt, { width: tcCols[2].width - 8, lineGap: 1.2 });
        const hMod = doc.heightOfString(modTxt, { width: tcCols[1].width - 8, lineGap: 1.2 });
        const hSum = doc.heightOfString(sumTxt, { width: tcCols[5].width - 8, lineGap: 1.2 });
        const rh = Math.max(22, Math.ceil(Math.max(hTitle, hMod, hSum)) + 9);

        ensureSpace(rh, drawTcHeader);

        doc.rect(MARGIN, y, CONTENT_W, rh).fill(idx % 2 === 1 ? "#f8fafc" : "#ffffff");
        doc.moveTo(MARGIN, y + rh).lineTo(MARGIN + CONTENT_W, y + rh).strokeColor("#e2e8f0").lineWidth(0.5).stroke();

        // Test ID
        doc.font("Helvetica-Bold").fontSize(7.2).fillColor("#0f172a")
          .text(idTxt, tcCols[0].x + 4, y + 5.5, { width: tcCols[0].width - 8, lineBreak: false });
        // Module
        doc.font("Helvetica").fontSize(7).fillColor("#475569")
          .text(modTxt, tcCols[1].x + 4, y + 5.5, { width: tcCols[1].width - 8, lineGap: 1.2 });
        // Title
        doc.font("Helvetica").fontSize(7.2).fillColor("#1e293b")
          .text(titleTxt, tcCols[2].x + 4, y + 5.5, { width: tcCols[2].width - 8, lineGap: 1.2 });
        // Prio / Sev
        doc.font("Helvetica-Bold").fontSize(6.8).fillColor(tc.severity === "CRITICAL" ? "#dc2626" : tc.severity === "HIGH" ? "#b45309" : "#475569")
          .text(prioTxt, tcCols[3].x + 3, y + 6, { width: tcCols[3].width - 6, align: "center", lineBreak: false });
        // Status pill
        const st = statusStyle(tc.status);
        const pillW = tcCols[4].width - 8;
        const pillX = tcCols[4].x + 4;
        const pillY = y + Math.max(4, (rh - 13) / 2);
        doc.roundedRect(pillX, pillY, pillW, 13, 3).fill(st.bg);
        doc.font("Helvetica-Bold").fontSize(6.2).fillColor(st.fg)
          .text(st.label, pillX, pillY + 3.5, { width: pillW, align: "center", lineBreak: false });
        // Actual Summary
        doc.font("Helvetica").fontSize(6.9).fillColor("#334155")
          .text(sumTxt, tcCols[5].x + 4, y + 5.5, { width: tcCols[5].width - 8, lineGap: 1.2 });

        y += rh;
      });
    }

    // ==================== SECTION 7: APPROVAL SIGN-OFF HISTORY ====================
    sectionHeader("7", "Approval History & Sign-Off");
    const ahCols = [
      { label: "Action / Status", width: 105 },
      { label: "Decision", width: 108 },
      { label: "By (Role)", width: 108 },
      { label: "Timestamp & Comment", width: 194.28 },
    ];
    let ax = MARGIN;
    for (const c of ahCols) { c.x = ax; ax += c.width; }

    const drawAhHeader = () => {
      doc.rect(MARGIN, y, CONTENT_W, 19).fill("#0f172a");
      doc.font("Helvetica-Bold").fontSize(7.5).fillColor("#ffffff");
      for (const c of ahCols) {
        doc.text(c.label, c.x + 5, y + 5.5, { width: c.width - 10, lineBreak: false });
      }
      y += 19;
    };

    const hist = report.approvalHistory || [];
    if (!hist.length) {
      doc.font("Helvetica").fontSize(8.2).fillColor("#64748b").text("No approval history entries.", MARGIN, y);
    } else {
      ensureSpace(42);
      drawAhHeader();
      hist.forEach((h, idx) => {
        const c1 = `${h.action || "—"} (${h.status || "—"})`;
        const c2 = String(h.decision || "—").replace(/_/g, " ");
        const c3 = `${h.byUsername || "system"} (${h.byRole || "SYSTEM"})`;
        const c4 = `${new Date(h.timestamp || Date.now()).toUTCString()}${h.comment ? `\n"${h.comment}"` : ""}`;
        doc.font("Helvetica").fontSize(7.4);
        const rh = Math.max(22, Math.ceil(doc.heightOfString(c4, { width: ahCols[3].width - 10, lineGap: 1.5 })) + 10);
        ensureSpace(rh, drawAhHeader);
        doc.rect(MARGIN, y, CONTENT_W, rh).fill(idx % 2 === 1 ? "#f8fafc" : "#ffffff");
        doc.moveTo(MARGIN, y + rh).lineTo(MARGIN + CONTENT_W, y + rh).strokeColor("#e2e8f0").lineWidth(0.5).stroke();
        doc.font("Helvetica-Bold").fillColor("#0f172a").text(c1, ahCols[0].x + 5, y + 6, { width: ahCols[0].width - 10, lineGap: 1.5 });
        doc.font("Helvetica").fillColor("#334155").text(c2, ahCols[1].x + 5, y + 6, { width: ahCols[1].width - 10, lineGap: 1.5 });
        doc.text(c3, ahCols[2].x + 5, y + 6, { width: ahCols[2].width - 10, lineGap: 1.5 });
        doc.text(c4, ahCols[3].x + 5, y + 6, { width: ahCols[3].width - 10, lineGap: 1.5 });
        y += rh;
      });
    }

    // ==================== RUNNING HEADERS (p2+) & FOOTERS (all pages) ====================
    // Temporarily zero top/bottom margins so PDFKit never spawns blank overflow pages when stamping headers/footers.
    const range = doc.bufferedPageRange();
    for (let i = range.start; i < range.start + range.count; i++) {
      doc.switchToPage(i);
      const oldTop = doc.page.margins.top;
      const oldBottom = doc.page.margins.bottom;
      doc.page.margins.top = 0;
      doc.page.margins.bottom = 0;
      if (i > range.start) {
        doc.font("Helvetica-Bold").fontSize(7.5).fillColor("#64748b")
          .text(`${report.issuerName || "ChargeRoam CertLab"}  •  OCPI ${ex.ocpiVersion || "2.2.1"} Compliance Report  •  ${certLabel}`, MARGIN, 18, { width: CONTENT_W, lineBreak: false });
        doc.moveTo(MARGIN, 30).lineTo(MARGIN + CONTENT_W, 30).strokeColor("#e2e8f0").lineWidth(0.5).stroke();
      }
      doc.moveTo(MARGIN, PAGE_H - 36).lineTo(MARGIN + CONTENT_W, PAGE_H - 36).strokeColor("#e2e8f0").lineWidth(0.5).stroke();
      doc.font("Helvetica").fontSize(7.2).fillColor("#64748b").text(
        `Confidential  •  All authorization headers & client OCPI credentials are masked`,
        MARGIN,
        PAGE_H - 27,
        { width: CONTENT_W - 90, align: "left", lineBreak: false }
      );
      doc.font("Helvetica-Bold").fontSize(7.2).fillColor("#475569").text(
        `Page ${i + 1} of ${range.count}`,
        MARGIN + CONTENT_W - 90,
        PAGE_H - 27,
        { width: 90, align: "right", lineBreak: false }
      );
      doc.page.margins.top = oldTop;
      doc.page.margins.bottom = oldBottom;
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
