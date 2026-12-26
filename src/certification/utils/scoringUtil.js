const DEFAULT_SCORING_CONFIG = {
  warningWeight: 0.5, // Default: PASS = 1.0, WARNING = 0.5, FAIL/BLOCKED/NOT_EXECUTED = 0.0
  certifiedMinScore: 95,
  certifiedMaxCritical: 0,
  certifiedMaxHigh: 0,
  observationsMinScore: 85,
  observationsMaxCritical: 0,
  failBelowScore: 80,
  requireAllExecutedForCertified: true,
  methodologyLabel:
    "Compliance % = ((PASS + WARNING × warningWeight) / (TOTAL − NOT_APPLICABLE)) × 100. BLOCKED and NOT_EXECUTED tests are never counted as passed.",
};

const PRIORITY_TO_SEVERITY = {
  P0: "CRITICAL",
  P1: "HIGH",
  P2: "MEDIUM",
  P3: "LOW",
};

const SEVERITY_ORDER = {
  CRITICAL: 0,
  HIGH: 1,
  MEDIUM: 2,
  LOW: 3,
  INFO: 4,
};

function priorityToSeverity(priority) {
  return PRIORITY_TO_SEVERITY[String(priority || "P1").toUpperCase()] || "HIGH";
}

function round2(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

/**
 * Compute overall and module-wise compliance statistics.
 * Input rows: array of { testCaseId, module, certificationLevel, status, severity, fieldComparison?, responseHeaders? }
 * opts: { levelConfig, endpointMatrix }
 */
function calculateComplianceScore(items = [], scoringConfig = {}, opts = {}) {
  const cfg = { ...DEFAULT_SCORING_CONFIG, ...(scoringConfig || {}) };
  const warningWeight = Number.isFinite(Number(cfg.warningWeight))
    ? Math.max(0, Math.min(1, Number(cfg.warningWeight)))
    : 0.5;

  const totals = {
    total: items.length,
    applicable: 0,
    executed: 0,
    pass: 0,
    fail: 0,
    warning: 0,
    blocked: 0,
    notApplicable: 0,
    notExecuted: 0,
    criticalIssues: 0,
    highIssues: 0,
    mediumIssues: 0,
    lowIssues: 0,
    compliancePct: 0,
    executionCoveragePct: 0,
    passRateExecutedPct: 0,
  };

  const moduleMap = new Map();

  for (const item of items) {
    const mod = item.module || "General";
    const status = String(item.status || "NOT_EXECUTED").toUpperCase();
    const severity = String(item.severity || "HIGH").toUpperCase();

    if (!moduleMap.has(mod)) {
      moduleMap.set(mod, {
        module: mod,
        total: 0,
        applicable: 0,
        executed: 0,
        pass: 0,
        fail: 0,
        warning: 0,
        blocked: 0,
        notApplicable: 0,
        notExecuted: 0,
        criticalIssues: 0,
        highIssues: 0,
        mediumIssues: 0,
        lowIssues: 0,
        compliancePct: 0,
        executionCoveragePct: 0,
      });
    }

    const m = moduleMap.get(mod);
    totals.total += 0; // already counted via items.length
    m.total += 1;

    if (status === "NOT_APPLICABLE") {
      totals.notApplicable += 1;
      m.notApplicable += 1;
      continue;
    }

    totals.applicable += 1;
    m.applicable += 1;

    switch (status) {
      case "PASS":
        totals.pass += 1;
        totals.executed += 1;
        m.pass += 1;
        m.executed += 1;
        break;
      case "WARNING":
        totals.warning += 1;
        totals.executed += 1;
        m.warning += 1;
        m.executed += 1;
        if (severity === "MEDIUM") {
          totals.mediumIssues += 1;
          m.mediumIssues += 1;
        } else {
          totals.lowIssues += 1;
          m.lowIssues += 1;
        }
        break;
      case "FAIL":
        totals.fail += 1;
        totals.executed += 1;
        m.fail += 1;
        m.executed += 1;
        if (severity === "CRITICAL") {
          totals.criticalIssues += 1;
          m.criticalIssues += 1;
        } else if (severity === "HIGH") {
          totals.highIssues += 1;
          m.highIssues += 1;
        } else if (severity === "MEDIUM") {
          totals.mediumIssues += 1;
          m.mediumIssues += 1;
        } else {
          totals.lowIssues += 1;
          m.lowIssues += 1;
        }
        break;
      case "BLOCKED":
        totals.blocked += 1;
        m.blocked += 1;
        break;
      case "NOT_EXECUTED":
      default:
        totals.notExecuted += 1;
        m.notExecuted += 1;
        break;
    }
  }

  if (totals.applicable > 0) {
    const weightedPass = totals.pass + totals.warning * warningWeight;
    totals.compliancePct = round2((weightedPass / totals.applicable) * 100);
    totals.executionCoveragePct = round2((totals.executed / totals.applicable) * 100);
  }
  if (totals.executed > 0) {
    const weightedPass = totals.pass + totals.warning * warningWeight;
    totals.passRateExecutedPct = round2((weightedPass / totals.executed) * 100);
  }

  const modules = [];
  for (const m of moduleMap.values()) {
    if (m.applicable > 0) {
      const wp = m.pass + m.warning * warningWeight;
      m.compliancePct = round2((wp / m.applicable) * 100);
      m.executionCoveragePct = round2((m.executed / m.applicable) * 100);
    }
    modules.push(m);
  }

  const decision = determineCertificationDecision(totals, cfg);
  const levelInfo = calculateLevelBreakdown(items, warningWeight, cfg, opts);

  return {
    methodology: {
      formula: `((PASS + WARNING * ${warningWeight}) / (TOTAL - NOT_APPLICABLE)) * 100`,
      warningWeight,
      certifiedMinScore: cfg.certifiedMinScore,
      observationsMinScore: cfg.observationsMinScore,
      failBelowScore: cfg.failBelowScore,
      requireAllExecutedForCertified: cfg.requireAllExecutedForCertified,
      description: cfg.methodologyLabel,
    },
    overall: totals,
    modules,
    levels: levelInfo.levels,
    level1Readiness: levelInfo.level1Readiness,
    optionalFieldStats: levelInfo.optionalFieldStats,
    level2ConfigSummary: levelInfo.level2ConfigSummary,
    achievedLevel: levelInfo.achievedLevel,
    recommendedDecision: decision.decision,
    decisionReasons: decision.reasons,
  };
}

/**
 * Evaluate readiness for:
 * - Level 1: Mandatory OCPI 2.2.1 (Endpoint Pre-Check Gate + Mandatory JSON Fields Gate + Execution Gate)
 * - Level 2: x-cih Custom Solutions (when enabled=false, aliases Level 1 == Level 2 and does NOT block Level 3!)
 * - Level 3: Level 1 + (Level 2 or alias) + Optional JSON Schema Field Coverage + LEVEL_3 extended cases
 */
function calculateLevelBreakdown(items = [], warningWeight = 0.5, cfg = DEFAULT_SCORING_CONFIG, opts = {}) {
  const levelCfg = opts?.levelConfig || {};
  const l1Cfg = levelCfg.LEVEL_1 || {};
  const l2Cfg = levelCfg.LEVEL_2 || {};
  const l3Cfg = levelCfg.LEVEL_3 || {};
  const l2Enabled = Boolean(l2Cfg.enabled);
  const endpointMatrix = opts?.endpointMatrix || null;

  const defs = [
    { level: "LEVEL_1", label: l1Cfg.label || "Level 1 · Mandatory OCPI 2.2.1" },
    { level: "LEVEL_2", label: l2Cfg.label || "Level 2 · x-cih Custom Solutions" },
    { level: "LEVEL_3", label: l3Cfg.label || "Level 3 · Optional Fields & Extensions" },
  ];

  const buckets = new Map();
  for (const d of defs) {
    buckets.set(d.level, {
      level: d.level,
      label: d.label,
      total: 0,
      applicable: 0,
      executed: 0,
      pass: 0,
      fail: 0,
      warning: 0,
      blocked: 0,
      notApplicable: 0,
      notExecuted: 0,
      criticalIssues: 0,
      highIssues: 0,
      compliancePct: 0,
      status: "NOT_STARTED",
      achieved: false,
      aliasedToLevel1: false,
      note: "",
    });
  }

  // Aggregate mandatory & optional JSON field coverage across executed tests
  let l1SchemaTests = 0;
  let l1SchemaTestsComplete = 0;
  let mandPresentTotal = 0;
  let mandTotalAll = 0;
  const missingMandatoryByTest = [];

  let optPresentTotal = 0;
  let optTotalAll = 0;
  let optSchemaTests = 0;
  const missingOptionalSample = [];

  for (const item of items) {
    const lvl = buckets.has(item.certificationLevel) ? item.certificationLevel : "LEVEL_1";
    const b = buckets.get(lvl);
    const st = String(item.status || "NOT_EXECUTED").toUpperCase();
    const sev = String(item.severity || "HIGH").toUpperCase();
    b.total += 1;
    if (st === "NOT_APPLICABLE") {
      b.notApplicable += 1;
      continue;
    }
    b.applicable += 1;
    if (st === "PASS") { b.pass += 1; b.executed += 1; }
    else if (st === "WARNING") { b.warning += 1; b.executed += 1; }
    else if (st === "FAIL") {
      b.fail += 1; b.executed += 1;
      if (sev === "CRITICAL") b.criticalIssues += 1;
      else if (sev === "HIGH") b.highIssues += 1;
    } else if (st === "BLOCKED") b.blocked += 1;
    else b.notExecuted += 1;

    const fc = item.fieldComparison;
    if (fc && typeof fc === "object") {
      if (lvl === "LEVEL_1" && (fc.mandatoryTotal || 0) > 0) {
        l1SchemaTests += 1;
        mandPresentTotal += (fc.mandatoryPresent || []).length;
        mandTotalAll += fc.mandatoryTotal || 0;
        const miss = fc.mandatoryMissing || [];
        if (miss.length === 0) {
          l1SchemaTestsComplete += 1;
        } else {
          missingMandatoryByTest.push({
            testCaseId: item.testCaseId || "UNKNOWN",
            module: item.module || "",
            missing: miss.slice(0, 12),
            missingCount: miss.length,
          });
        }
      }
      if ((fc.optionalTotal || 0) > 0) {
        optSchemaTests += 1;
        optPresentTotal += (fc.optionalPresent || []).length;
        optTotalAll += fc.optionalTotal || 0;
        const om = fc.optionalMissing || [];
        if (om.length > 0 && missingOptionalSample.length < 15) {
          missingOptionalSample.push({
            testCaseId: item.testCaseId || "UNKNOWN",
            module: item.module || "",
            missing: om.slice(0, 8),
            missingCount: om.length,
          });
        }
      }
    }
  }

  // Evaluate Level 1 Endpoint Gate
  const requireL1Endpoints = l1Cfg.requireLevel1Endpoints !== false;
  const endpointGate = {
    required: requireL1Endpoints,
    checked: Boolean(endpointMatrix?.checkedAt),
    level1Required: endpointMatrix?.summary?.level1Required ?? 0,
    level1Available: endpointMatrix?.summary?.level1Available ?? 0,
    level1Missing: endpointMatrix?.summary?.level1Missing ?? 0,
    http200Errors: endpointMatrix?.summary?.http200WithOcpiError ?? 0,
    mustHaveGaps: endpointMatrix?.summary?.mustHaveGaps ?? 0,
    passed: false,
    reason: "",
  };
  if (!requireL1Endpoints) {
    endpointGate.passed = true;
    endpointGate.reason = "Endpoint gate disabled in configuration.";
  } else if (!endpointMatrix?.checkedAt) {
    endpointGate.passed = false;
    endpointGate.reason = "Endpoint Pre-Check has not been run yet.";
  } else if (endpointGate.level1Missing > 0) {
    endpointGate.passed = false;
    endpointGate.reason = `${endpointGate.level1Missing} mandatory Level 1 module(s) missing or role-mismatched.`;
  } else if (endpointGate.http200Errors > 0) {
    endpointGate.passed = false;
    endpointGate.reason = `${endpointGate.http200Errors} endpoint(s) returned HTTP 200 with a hidden OCPI error.`;
  } else if (endpointGate.mustHaveGaps > 0) {
    endpointGate.passed = false;
    endpointGate.reason = `${endpointGate.mustHaveGaps} Must-Have endpoint/method gap(s) unresolved.`;
  } else {
    endpointGate.passed = true;
    endpointGate.reason = `All ${endpointGate.level1Available}/${endpointGate.level1Required} Level 1 modules available with 0 HTTP 200 OCPI errors.`;
  }

  // Evaluate Level 1 Mandatory JSON Fields Gate
  const requireMandFields = l1Cfg.requireAllMandatoryFields !== false;
  const mandatoryFieldsGate = {
    required: requireMandFields,
    schemaTestsChecked: l1SchemaTests,
    schemaTestsComplete: l1SchemaTestsComplete,
    presentCount: mandPresentTotal,
    totalCount: mandTotalAll,
    coveragePct: mandTotalAll > 0 ? round2((mandPresentTotal / mandTotalAll) * 100) : 100,
    missingByTest: missingMandatoryByTest,
    passed: !requireMandFields || missingMandatoryByTest.length === 0,
    reason:
      missingMandatoryByTest.length > 0
        ? `${missingMandatoryByTest.length} test(s) missing mandatory OCPI 2.2.1 field(s).`
        : l1SchemaTests > 0
          ? `100% mandatory fields present across ${l1SchemaTests} schema-validated Level 1 test(s).`
          : "No schema-validated Level 1 executions recorded yet.",
  };

  // Optional fields stats (Level 3)
  const optionalFieldStats = {
    schemaTestsChecked: optSchemaTests,
    presentCount: optPresentTotal,
    totalCount: optTotalAll,
    coveragePct: optTotalAll > 0 ? round2((optPresentTotal / optTotalAll) * 100) : 0,
    minRequiredPct: Number(l3Cfg.minOptionalFieldCoveragePct ?? 90),
    missingSample: missingOptionalSample,
  };

  // Compute Pending Actions list for Level 1 Certified
  const pendingActions = [];
  if (!endpointGate.passed) {
    pendingActions.push({
      gate: "ENDPOINTS",
      priority: "CRITICAL",
      label: endpointGate.reason,
      action: endpointGate.checked ? "Open Endpoint Pre-Check tab" : "Run Check Endpoint Matrix",
      targetTab: "precheck",
    });
  }
  if (missingMandatoryByTest.length > 0) {
    for (const mm of missingMandatoryByTest.slice(0, 10)) {
      pendingActions.push({
        gate: "MANDATORY_FIELDS",
        priority: "HIGH",
        label: `${mm.testCaseId} missing mandatory field(s): ${mm.missing.slice(0, 4).join(", ")}${mm.missingCount > 4 ? ` +${mm.missingCount - 4}` : ""}`,
        action: `Fix in ${mm.module}`,
        targetTab: "testcases",
        module: mm.module,
      });
    }
  }

  const levels = [];
  let priorAchieved = true;
  let achievedLevel = "NONE";
  let l1Achieved = false;
  let l1ExecutionPassed = false;
  const l1Bucket = buckets.get("LEVEL_1");

  if (l1Bucket.notExecuted > 0 || l1Bucket.blocked > 0) {
    pendingActions.push({
      gate: "EXECUTION",
      priority: "MEDIUM",
      label: `${l1Bucket.notExecuted} Level 1 test(s) not executed, ${l1Bucket.blocked} blocked.`,
      action: "Complete remaining milestones in Test Cases tab",
      targetTab: "testcases",
    });
  }
  if (l1Bucket.fail > 0) {
    pendingActions.push({
      gate: "EXECUTION",
      priority: "CRITICAL",
      label: `${l1Bucket.fail} Level 1 test(s) failed (${l1Bucket.criticalIssues} CRITICAL, ${l1Bucket.highIssues} HIGH).`,
      action: "Fix & retest failures or document waivers",
      targetTab: "issues",
    });
  }

  for (const d of defs) {
    const b = buckets.get(d.level);
    if (b.applicable > 0) {
      b.compliancePct = round2(((b.pass + b.warning * warningWeight) / b.applicable) * 100);
    }

    if (d.level === "LEVEL_1") {
      const minScore = Number(l1Cfg.minCompliancePct ?? cfg.certifiedMinScore ?? 95);
      const maxCrit = Number(l1Cfg.maxCritical ?? cfg.certifiedMaxCritical ?? 0);
      const maxHigh = Number(l1Cfg.maxHigh ?? cfg.certifiedMaxHigh ?? 0);
      const reqAllExec = l1Cfg.requireAllExecuted !== false;

      if (b.total === 0) {
        b.status = "NO_CASES";
        b.note = "No applicable Level 1 test cases.";
        priorAchieved = false;
      } else if (b.criticalIssues > maxCrit) {
        b.status = "FAIL";
        b.note = `${b.criticalIssues} CRITICAL issue(s) blocking LEVEL_1.`;
        priorAchieved = false;
      } else if (reqAllExec && (b.notExecuted > 0 || b.blocked > 0)) {
        b.status = "INCOMPLETE";
        b.note = `${b.notExecuted} not executed, ${b.blocked} blocked${!endpointGate.passed ? " · Endpoint gate pending" : ""}.`;
        priorAchieved = false;
      } else {
        l1ExecutionPassed = b.compliancePct >= minScore && b.highIssues <= maxHigh;
        if (l1ExecutionPassed && endpointGate.passed && mandatoryFieldsGate.passed) {
          b.achieved = true;
          b.status = "ACHIEVED";
          b.note = `Level 1 Certified (${b.compliancePct}%, endpoints ready, mandatory fields 100%).`;
          achievedLevel = "LEVEL_1";
          l1Achieved = true;
        } else {
          const blockers = [];
          if (!l1ExecutionPassed) blockers.push(`score ${b.compliancePct}% / High ${b.highIssues}`);
          if (!endpointGate.passed) blockers.push("endpoint pre-check pending/failed");
          if (!mandatoryFieldsGate.passed) blockers.push(`${missingMandatoryByTest.length} test(s) missing mandatory fields`);
          b.status = "FAIL";
          b.note = `Blocked by: ${blockers.join(" · ")}.`;
          priorAchieved = false;
        }
      }
    } else if (d.level === "LEVEL_2") {
      if (!l2Enabled) {
        // Level 2 == Level 1 when x-cih rules are disabled! Does NOT block Level 3.
        b.aliasedToLevel1 = true;
        b.compliancePct = l1Bucket.compliancePct;
        b.applicable = l1Bucket.applicable;
        b.executed = l1Bucket.executed;
        b.pass = l1Bucket.pass;
        b.fail = l1Bucket.fail;
        b.warning = l1Bucket.warning;
        if (l1Achieved) {
          b.achieved = true;
          b.status = "ALIASED_TO_L1";
          b.note = "x-cih rules disabled in Configuration — Level 2 equals Level 1 (achieved).";
          achievedLevel = "LEVEL_2";
        } else {
          b.status = "ALIASED_TO_L1";
          b.note = "x-cih rules disabled in Configuration — Level 2 equals Level 1 (pending Level 1).";
        }
      } else {
        // Level 2 enabled: enforce LEVEL_2 test cases + configured requiredHeaders
        const reqHdrs = Array.isArray(l2Cfg.requiredHeaders) ? l2Cfg.requiredHeaders.filter(Boolean) : [];
        let missingHdrs = [];
        if (reqHdrs.length) {
          const seenHdrs = new Set();
          for (const it of items) {
            for (const hk of Object.keys(it.responseHeaders || {})) seenHdrs.add(hk.toLowerCase());
            for (const hk of Object.keys(it.requestHeaders || {})) seenHdrs.add(hk.toLowerCase());
          }
          missingHdrs = reqHdrs.filter((h) => !seenHdrs.has(String(h).toLowerCase()));
        }
        const minScore = Number(l2Cfg.minCompliancePct ?? 95);
        const maxHigh = Number(l2Cfg.maxHigh ?? 0);
        if (!priorAchieved) {
          b.status = "BLOCKED_BY_PRIOR_LEVEL";
          b.note = "Achieve Level 1 before earning Level 2.";
        } else if (missingHdrs.length > 0) {
          b.status = "FAIL";
          b.note = `Missing x-cih required header(s): ${missingHdrs.join(", ")}.`;
          priorAchieved = false;
        } else if (b.total === 0) {
          b.achieved = true;
          b.status = "ACHIEVED";
          b.note = reqHdrs.length
            ? `All configured x-cih headers verified (${reqHdrs.join(", ")}).`
            : "Level 2 enabled (no extra LEVEL_2 test cases pending).";
          achievedLevel = "LEVEL_2";
        } else if (b.criticalIssues > 0) {
          b.status = "FAIL";
          b.note = `${b.criticalIssues} CRITICAL x-cih issue(s) blocking LEVEL_2.`;
          priorAchieved = false;
        } else if (b.notExecuted > 0 || b.blocked > 0) {
          b.status = "INCOMPLETE";
          b.note = `${b.notExecuted} not executed, ${b.blocked} blocked.`;
          priorAchieved = false;
        } else if (b.compliancePct >= minScore && b.highIssues <= maxHigh) {
          b.achieved = true;
          b.status = "ACHIEVED";
          b.note = `Meets Level 2 x-cih criteria (${b.compliancePct}%).`;
          achievedLevel = "LEVEL_2";
        } else {
          b.status = "FAIL";
          b.note = `Score ${b.compliancePct}% (needs >= ${minScore}%) or High issues ${b.highIssues}.`;
          priorAchieved = false;
        }
      }
    } else {
      // LEVEL_3: Mandatory + Optional JSON Schema Fields + LEVEL_3 extended feature tests
      const minScore = Number(l3Cfg.minCompliancePct ?? 90);
      const maxHigh = Number(l3Cfg.maxHigh ?? 2);
      const minOpt = Number(l3Cfg.minOptionalFieldCoveragePct ?? 90);
      const optOk = optionalFieldStats.schemaTestsChecked > 0 && optionalFieldStats.coveragePct >= minOpt;

      if (!priorAchieved) {
        b.status = "BLOCKED_BY_PRIOR_LEVEL";
        b.note = `Achieve ${l2Enabled ? "Level 2" : "Level 1"} before earning Level 3 (optional fields: ${optionalFieldStats.coveragePct}% / ${minOpt}% req.).`;
      } else if (b.criticalIssues > 0) {
        b.status = "FAIL";
        b.note = `${b.criticalIssues} CRITICAL issue(s) blocking LEVEL_3.`;
      } else if (b.notExecuted > 0 || b.blocked > 0) {
        b.status = "INCOMPLETE";
        b.note = `${b.notExecuted} not executed, ${b.blocked} blocked · Optional fields: ${optionalFieldStats.coveragePct}% / ${minOpt}%.`;
      } else if (b.compliancePct >= minScore && b.highIssues <= maxHigh && optOk) {
        b.achieved = true;
        b.status = "ACHIEVED";
        b.note = `Full Level 3 achieved (${b.compliancePct}% cases · ${optionalFieldStats.coveragePct}% optional fields).`;
        achievedLevel = "LEVEL_3";
      } else {
        b.status = "FAIL";
        b.note = `Optional fields ${optionalFieldStats.coveragePct}% (needs >= ${minOpt}%) · Cases ${b.compliancePct}% (needs >= ${minScore}%).`;
      }
    }
    levels.push(b);
  }

  return {
    levels,
    achievedLevel,
    level1Readiness: {
      achieved: l1Achieved,
      gates: {
        endpoints: endpointGate,
        mandatoryFields: mandatoryFieldsGate,
        execution: {
          passed: l1ExecutionPassed,
          total: l1Bucket.total,
          applicable: l1Bucket.applicable,
          executed: l1Bucket.executed,
          pass: l1Bucket.pass,
          fail: l1Bucket.fail,
          warning: l1Bucket.warning,
          blocked: l1Bucket.blocked,
          notExecuted: l1Bucket.notExecuted,
          compliancePct: l1Bucket.compliancePct,
          minRequiredPct: Number(l1Cfg.minCompliancePct ?? cfg.certifiedMinScore ?? 95),
        },
      },
      pendingActions,
    },
    optionalFieldStats,
    level2ConfigSummary: {
      enabled: l2Enabled,
      extensionTag: l2Cfg.extensionTag || "x-cih",
      requiredHeaders: Array.isArray(l2Cfg.requiredHeaders) ? l2Cfg.requiredHeaders : [],
      customRulesNote: l2Cfg.customRulesNote || "",
    },
  };
}

function determineCertificationDecision(overall, cfg = DEFAULT_SCORING_CONFIG) {
  const reasons = [];

  if (overall.applicable === 0) {
    return {
      decision: "ASSESSMENT_INCOMPLETE",
      reasons: ["No applicable test cases are configured for this project."],
    };
  }

  if (overall.criticalIssues > (cfg.certifiedMaxCritical ?? 0)) {
    reasons.push(
      `${overall.criticalIssues} CRITICAL (breaking) issue(s) failed.`
    );
  }

  if (overall.notExecuted > 0 || overall.blocked > 0) {
    if (overall.criticalIssues > 0) {
      reasons.push(
        `${overall.notExecuted} test(s) not executed and ${overall.blocked} test(s) blocked.`
      );
      return { decision: "NOT_CERTIFIED", reasons };
    }
    if (cfg.requireAllExecutedForCertified) {
      reasons.push(
        `Assessment incomplete: ${overall.notExecuted} test(s) not executed and ${overall.blocked} test(s) blocked.`
      );
      return { decision: "ASSESSMENT_INCOMPLETE", reasons };
    }
  }

  if (overall.criticalIssues > (cfg.certifiedMaxCritical ?? 0)) {
    return { decision: "NOT_CERTIFIED", reasons };
  }

  if (overall.compliancePct < (cfg.failBelowScore ?? 80)) {
    reasons.push(
      `Overall compliance score ${overall.compliancePct}% is below minimum threshold (${cfg.failBelowScore ?? 80}%).`
    );
    return { decision: "NOT_CERTIFIED", reasons };
  }

  if (
    overall.highIssues <= (cfg.certifiedMaxHigh ?? 0) &&
    overall.compliancePct >= (cfg.certifiedMinScore ?? 95)
  ) {
    reasons.push(
      `Passed with ${overall.compliancePct}% compliance, 0 CRITICAL issues, and ${overall.highIssues} HIGH issues.`
    );
    return { decision: "CERTIFIED", reasons };
  }

  if (
    overall.criticalIssues <= (cfg.observationsMaxCritical ?? 0) &&
    overall.compliancePct >= (cfg.observationsMinScore ?? 85)
  ) {
    reasons.push(
      `Compliance score is ${overall.compliancePct}% with 0 CRITICAL issues and ${overall.highIssues} HIGH / ${overall.mediumIssues} MEDIUM / ${overall.lowIssues} LOW observations.`
    );
    return { decision: "CERTIFIED_WITH_OBSERVATIONS", reasons };
  }

  reasons.push(
    `Compliance score ${overall.compliancePct}% did not meet certification threshold (${cfg.observationsMinScore ?? 85}%).`
  );
  return { decision: "NOT_CERTIFIED", reasons };
}

module.exports = {
  DEFAULT_SCORING_CONFIG,
  PRIORITY_TO_SEVERITY,
  SEVERITY_ORDER,
  priorityToSeverity,
  calculateComplianceScore,
  calculateLevelBreakdown,
  determineCertificationDecision,
};
