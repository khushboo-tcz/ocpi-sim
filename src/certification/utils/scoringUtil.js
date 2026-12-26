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
 * Input rows: array of { module, status, severity, isMandatory }
 */
function calculateComplianceScore(items = [], scoringConfig = {}) {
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
  const levelInfo = calculateLevelBreakdown(items, warningWeight, cfg);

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
    achievedLevel: levelInfo.achievedLevel,
    recommendedDecision: decision.decision,
    decisionReasons: decision.reasons,
  };
}

/**
 * Evaluate readiness for Level 1 (Mandatory OCPI 2.2.1), Level 2 (x-cih Custom Solutions),
 * and Level 3 (Optional Field & Extended Feature Integration).
 * A higher level can only be achieved if all lower levels are achieved.
 */
function calculateLevelBreakdown(items = [], warningWeight = 0.5, cfg = DEFAULT_SCORING_CONFIG) {
  const defs = [
    { level: "LEVEL_1", label: "Level 1 · Mandatory OCPI 2.2.1" },
    { level: "LEVEL_2", label: "Level 2 · x-cih Custom Solutions" },
    { level: "LEVEL_3", label: "Level 3 · Optional Fields & Extensions" },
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
      note: "",
    });
  }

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
  }

  const levels = [];
  let priorAchieved = true;
  let achievedLevel = "NONE";

  for (const d of defs) {
    const b = buckets.get(d.level);
    if (b.applicable > 0) {
      b.compliancePct = round2(((b.pass + b.warning * warningWeight) / b.applicable) * 100);
    }

    if (b.total === 0) {
      if (d.level === "LEVEL_2") {
        b.status = "PENDING_RULES";
        b.note = 'No x-cih custom test cases configured yet. Add LEVEL_2 cases in Catalogue to certify Level 2.';
        priorAchieved = false;
      } else {
        b.status = "NO_CASES";
        b.note = "No applicable test cases for this level.";
      }
    } else if (b.criticalIssues > 0) {
      b.status = "FAIL";
      b.note = `${b.criticalIssues} CRITICAL issue(s) blocking ${d.level}.`;
      priorAchieved = false;
    } else if (b.notExecuted > 0 || b.blocked > 0) {
      b.status = "INCOMPLETE";
      b.note = `${b.notExecuted} not executed, ${b.blocked} blocked.`;
      priorAchieved = false;
    } else {
      const minScore = d.level === "LEVEL_3" ? 90 : (cfg.certifiedMinScore ?? 95);
      const maxHigh = d.level === "LEVEL_3" ? 2 : (cfg.certifiedMaxHigh ?? 0);
      if (priorAchieved && b.compliancePct >= minScore && b.highIssues <= maxHigh) {
        b.achieved = true;
        b.status = "ACHIEVED";
        b.note = `Meets ${d.label} criteria (${b.compliancePct}%).`;
        achievedLevel = d.level;
      } else if (!priorAchieved) {
        b.status = "BLOCKED_BY_PRIOR_LEVEL";
        b.note = `Complete and pass preceding certification level before earning ${d.level}.`;
      } else {
        b.status = "FAIL";
        b.note = `Score ${b.compliancePct}% (needs >= ${minScore}%) or High issues ${b.highIssues} (max ${maxHigh}).`;
        priorAchieved = false;
      }
    }
    levels.push(b);
  }

  return { levels, achievedLevel };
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
