const fs = require("node:fs");
const path = require("node:path");
const ExcelJS = require("exceljs");
const CertTestCase = require("../models/CertTestCase");
const { getConnectionStatus } = require("../../db/connection");
const { priorityToSeverity } = require("../utils/scoringUtil");
const { resolveSchemaRef } = require("../engine/schemaValidator");

const DEFAULT_XLSX_PATH = path.join(
  __dirname,
  "..",
  "..",
  "..",
  "docs",
  "OCPI_2.2.1_Conformance_Test_Cases.xlsx"
);
const DEFAULT_JSON_PATH = path.join(
  __dirname,
  "..",
  "suites",
  "ocpi-2.2.1.json"
);

function cellText(val) {
  if (val === null || val === undefined) return "";
  if (typeof val === "object") {
    if (val.text) return String(val.text).trim();
    if (Array.isArray(val.richText)) {
      return val.richText.map((r) => r.text || "").join("").trim();
    }
    if (val.result !== undefined) return String(val.result).trim();
  }
  return String(val).trim();
}

function parseHttpMethodAndPath(endpointSpec = "") {
  const s = String(endpointSpec || "").trim();
  const m = s.match(/^(GET|POST|PUT|PATCH|DELETE)\s+(\S+)/i);
  if (m) {
    return { httpMethod: m[1].toUpperCase(), pathPattern: m[2] };
  }
  if (/^put\s*\/\s*patch/i.test(s)) {
    const rest = s.split(/\s+/).slice(-1)[0] || "";
    return { httpMethod: "PUT", pathPattern: rest };
  }
  return { httpMethod: "GET", pathPattern: s };
}

function inferExecutionType(testCaseId, moduleName, role, endpointSpec) {
  const id = String(testCaseId || "").toUpperCase();
  const ep = String(endpointSpec || "").toLowerCase();

  // E2E flows require multi-step orchestration or engineer verification
  if (id.startsWith("E2E-")) return "SEMI_AUTOMATED";

  // Interactive callbacks where the client initiates requests toward our tool
  if (
    id.startsWith("CMD-EMSP-") ||
    id.startsWith("CHP-SCSP-") ||
    id.startsWith("HUB-HUB-") ||
    ep.includes("{response_url}")
  ) {
    return "SEMI_AUTOMATED";
  }

  // Credentials handshake, rotation, and async command callbacks use our run-scoped mock counterparty
  if (
    ["CRD-ALL-001", "CRD-ALL-003", "CRD-ALL-010", "CRD-ALL-011"].includes(id) ||
    ["CMD-CPO-001", "CMD-CPO-002", "CMD-CPO-003", "CMD-CPO-004", "CMD-CPO-005"].includes(id) ||
    ["CHP-CPO-001", "CHP-CPO-002", "CHP-CPO-003"].includes(id)
  ) {
    return "SEMI_AUTOMATED";
  }

  // Precondition-dependent / optional hardware / Eichrecht cases
  if (
    ["LOC-CPO-011", "CMD-CPO-007", "CDR-EMSP-005", "CHP-CPO-006"].includes(id)
  ) {
    return "MANUAL";
  }

  return "AUTOMATED";
}

function inferBreakingFlag(testCaseId, priority, category) {
  if (priority === "P0") return true;
  if (
    [
      "TRN-ALL-009",
      "TRN-ALL-013",
      "CRD-ALL-006",
      "CRD-ALL-012",
      "LOC-EMSP-011",
      "LOC-EMSP-012",
      "LOC-EMSP-013",
      "TAR-EMSP-007",
      "SES-CPO-003",
      "CDR-EMSP-001",
      "CDR-EMSP-008",
      "CDR-EMSP-009",
    ].includes(testCaseId)
  ) {
    return true;
  }
  return category === "Schema" && priority === "P0";
}

/**
 * Classify each test case into the 3-tier Certification Level model:
 * - LEVEL_1: Pure OCPI 2.2.1 mandatory standard fields, endpoints & core flows
 * - LEVEL_2: Customer-specific x-cih extensions (added via catalogue or config)
 * - LEVEL_3: Optional fields, extended modules & P2 / Edge Case integrations
 */
const LEVEL_3_IDS = new Set([
  // Optional location & tariff fields
  "LOC-CPO-011",
  "TAR-CPO-004",
  "TAR-EMSP-002",
  // Optional CDR features (VAT snapshots, Credit CDR, Eichrecht signed_data)
  "CDR-EMSP-003",
  "CDR-EMSP-004",
  "CDR-EMSP-005",
  // Optional session charging preferences
  "SES-CPO-004",
  "SES-CPO-005",
  // Optional commands (Reservations & Unlock Connector)
  "CMD-CPO-003",
  "CMD-CPO-004",
  "CMD-CPO-005",
  "CMD-CPO-010",
  "CMD-CPO-011",
  // Extended E2E flows covering optional features
  "E2E-004",
  "E2E-005",
  "E2E-006",
  "E2E-008",
]);

function inferCertificationLevel(testCaseId, moduleName, priority, category) {
  const id = String(testCaseId || "").toUpperCase();
  const mod = String(moduleName || "").toLowerCase();
  if (
    LEVEL_3_IDS.has(id) ||
    mod === "charging profiles" ||
    mod === "hub client info" ||
    priority === "P2" ||
    category === "Edge Case"
  ) {
    return { certificationLevel: "LEVEL_3", isOptionalFeature: true, extensionTag: "" };
  }
  return { certificationLevel: "LEVEL_1", isOptionalFeature: false, extensionTag: "" };
}

function inferDependencies(testCaseId) {
  if (testCaseId === "VER-ALL-002" || testCaseId === "VER-ALL-003" || testCaseId === "VER-ALL-004" || testCaseId === "VER-ALL-007") {
    return ["VER-ALL-001"];
  }
  if (["CRD-ALL-002", "CRD-ALL-003", "CRD-ALL-004", "CRD-ALL-005", "CRD-ALL-006", "CRD-ALL-007"].includes(testCaseId)) {
    return ["CRD-ALL-001"];
  }
  if (testCaseId === "LOC-EMSP-002" || testCaseId === "LOC-EMSP-003" || testCaseId === "LOC-EMSP-004") {
    return ["LOC-EMSP-001"];
  }
  if (testCaseId === "LOC-EMSP-006") return ["LOC-EMSP-005"];
  if (testCaseId === "LOC-EMSP-008" || testCaseId === "LOC-EMSP-009") return ["LOC-EMSP-007"];
  if (["TAR-EMSP-003", "TAR-EMSP-004", "TAR-EMSP-005"].includes(testCaseId)) return ["TAR-EMSP-001"];
  if (["TOK-CPO-003", "TOK-CPO-004"].includes(testCaseId)) return ["TOK-CPO-001"];
  if (["SES-EMSP-002", "SES-EMSP-003", "SES-EMSP-004"].includes(testCaseId)) return ["SES-EMSP-001"];
  if (testCaseId === "CDR-EMSP-002") return ["CDR-EMSP-001"];
  return [];
}

function buildCuratedRca(testCaseId, moduleName, expectedResult, specReference) {
  const map = {
    "TRN-ALL-004": {
      possibleCauses: [
        "Server authentication middleware accepts raw unencoded tokens instead of enforcing Base64 decoding per OCPI 2.2.1.",
      ],
      impact: "Breaks interoperability with strict OCPI 2.2.1 partners that mandate Base64 credentials token encoding.",
      recommendation: "Decode Base64 from `Authorization: Token <base64>` and reject non-Base64 values with HTTP 401/400 (OCPI 2001).",
    },
    "TRN-ALL-009": {
      possibleCauses: [
        "JSON body-parser syntax errors are falling through to a generic 500 error handler.",
      ],
      impact: "Unhandled 500 responses trigger partner retry storms and violate OCPI transport error handling.",
      recommendation: "Add an Express/framework error handler catching JSON SyntaxError and returning HTTP 400 with OCPI status_code 2001.",
    },
    "TRN-ALL-013": {
      possibleCauses: [
        "Global OCPI routing-header middleware is incorrectly applied to configuration modules (`versions`, `credentials`, `hubclientinfo`).",
      ],
      impact: "Breaks initial onboarding and hub status exchange because configuration endpoints are point-to-point.",
      recommendation: "Exempt `/versions`, `/credentials`, and `/hubclientinfo` routes from requiring `OCPI-from-*` / `OCPI-to-*` headers.",
    },
    "CRD-ALL-006": {
      possibleCauses: [
        "Bootstrap Token A is not deleted or revoked after `POST /credentials` completes successfully.",
      ],
      impact: "Security vulnerability — initial onboarding token remains usable after live token exchange.",
      recommendation: "Atomically revoke Token A immediately upon persisting Token C during `POST /credentials`.",
    },
    "LOC-EMSP-012": {
      possibleCauses: [
        "Location schema accepts ISO-3166 alpha-2 (`IN`) instead of alpha-3 (`IND`) in `country`, or skips coordinate regex validation.",
      ],
      impact: "Breaks strict roaming hubs and mapping UIs that rely on ISO-3166 alpha-3 country codes.",
      recommendation: "Enforce 3-letter uppercase ISO-3166 alpha-3 for `country` (keep alpha-2 for `country_code`) and validate lat/lon regex.",
    },
    "LOC-EMSP-013": {
      possibleCauses: [
        "PATCH endpoint merges partial payloads without verifying presence of mandatory `last_updated` timestamp.",
      ],
      impact: "Breaks delta sync (`date_from`/`date_to` polling) across roaming partners.",
      recommendation: "Require valid RFC 3339 `last_updated` on all PATCH requests; reject missing values with HTTP 400 / OCPI 2001.",
    },
    "TOK-CPO-002": {
      possibleCauses: [
        "Database unique index for tokens uses only `(country_code, party_id, uid)` and omits `type`.",
      ],
      impact: "APP_USER and RFID tokens sharing the same UID overwrite each other.",
      recommendation: "Change the token composite unique key to `(country_code, party_id, uid, type)`.",
    },
    "SES-CPO-003": {
      possibleCauses: [
        "`GET /sessions` treats `date_from` as optional (OCPI 2.1.1 behavior) instead of mandatory (OCPI 2.2.1).",
      ],
      impact: "Allows unbounded full-table session pulls and fails strict OCPI 2.2.1 compliance.",
      recommendation: "Validate presence and RFC 3339 format of `date_from` on `GET /sessions`, returning HTTP 400 / OCPI 2001 when omitted.",
    },
    "CDR-EMSP-001": {
      possibleCauses: [
        "`POST /cdrs` stores the CDR but omits the mandatory HTTP `Location` response header pointing to the created CDR resource.",
      ],
      impact: "CPOs cannot retrieve or reconcile submitted CDRs after posting.",
      recommendation: "Return HTTP 201 (or 200) with `Location: <absolute_url_to_created_cdr>` header.",
    },
  };

  if (map[testCaseId]) {
    return {
      ...map[testCaseId],
      retestSteps: `Fix the issue in the ${moduleName} module, deploy to the test environment, and rerun ${testCaseId}.`,
    };
  }

  return {
    possibleCauses: [
      `Implementation of ${moduleName} deviated from expected OCPI 2.2.1 behavior described in ${specReference || "the specification"}.`,
    ],
    impact: "",
    recommendation: `Ensure the endpoint satisfies: ${expectedResult}`,
    retestSteps: `Apply the fix on the client ${moduleName} endpoint and rerun ${testCaseId}.`,
  };
}

function parseRolesFromE2E(rolesText = "") {
  const s = String(rolesText).toUpperCase();
  const roles = [];
  if (s.includes("ALL")) return ["ALL"];
  if (s.includes("CPO")) roles.push("CPO");
  if (s.includes("EMSP")) roles.push("EMSP");
  if (s.includes("HUB")) roles.push("HUB");
  return roles.length ? roles : ["ALL"];
}

async function parseWorkbookToTestCases(xlsxPath = DEFAULT_XLSX_PATH, definitionVersion = "1.0.0") {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(xlsxPath);

  const testCases = [];
  let sortOrder = 1;

  // 1. Sheet: All Test Cases
  const allSheet = workbook.getWorksheet("All Test Cases");
  if (allSheet) {
    allSheet.eachRow((row, rowNumber) => {
      if (rowNumber === 1) return;
      const testCaseId = cellText(row.getCell(1).value).toUpperCase();
      if (!testCaseId) return;

      const moduleName = cellText(row.getCell(2).value);
      const roleRaw = cellText(row.getCell(3).value).toUpperCase() || "ALL";
      const interfaceType = cellText(row.getCell(4).value) || "Common";
      const category = cellText(row.getCell(5).value) || "Happy Path";
      const priority = cellText(row.getCell(6).value).toUpperCase() || "P1";
      const title = cellText(row.getCell(7).value);
      const endpointSpec = cellText(row.getCell(8).value);
      const testInput = cellText(row.getCell(9).value);
      const expectedHttp = cellText(row.getCell(10).value);
      const expectedOcpi = cellText(row.getCell(11).value);
      const expectedResult = cellText(row.getCell(12).value);
      const specReference = cellText(row.getCell(13).value);

      const { httpMethod, pathPattern } = parseHttpMethodAndPath(endpointSpec);
      const executionType = inferExecutionType(testCaseId, moduleName, roleRaw, endpointSpec);
      const severity = priorityToSeverity(priority);
      const isBreakingIfFailed = inferBreakingFlag(testCaseId, priority, category);
      const applicableRoles = [roleRaw];

      const doc = {
        testCaseId,
        definitionVersion,
        ocpiVersion: "2.2.1",
        itemType: "MODULE",
        module: moduleName,
        modulesCovered: [moduleName],
        applicableRoles,
        interfaceType,
        category,
        priority,
        severity,
        isBreakingIfFailed,
        ...inferCertificationLevel(testCaseId, moduleName, priority, category),
        executionType,
        title,
        objective: `Verify ${title} for OCPI 2.2.1 ${moduleName} (${roleRaw} / ${interfaceType}).`,
        endpointSpec,
        httpMethod,
        pathPattern,
        preconditions:
          testInput && /prerequisite/i.test(testInput) ? [testInput] : [],
        testInput,
        requestTemplate: null,
        expectedHttp,
        expectedOcpi,
        expectedResult,
        executionSteps: [
          `Prepare request for ${endpointSpec || moduleName}`,
          testInput || "Execute with project OCPI credentials",
          `Validate HTTP (${expectedHttp}), OCPI (${expectedOcpi}), and OCPI 2.2.1 assertions`,
        ],
        validationRules: [
          { type: "http_status", expected: expectedHttp },
          { type: "ocpi_status", expected: expectedOcpi },
          { type: "schema_or_rules", expected: expectedResult },
        ],
        schemaRef: null,
        specReference,
        dependencies: inferDependencies(testCaseId),
        rcaTemplate: buildCuratedRca(testCaseId, moduleName, expectedResult, specReference),
        sourceFile: path.basename(xlsxPath),
        sortOrder: sortOrder++,
        isActive: true,
      };
      doc.schemaRef = resolveSchemaRef(doc);
      testCases.push(doc);
    });
  }

  // 2. Sheet: E2E Business Flows
  const e2eSheet = workbook.getWorksheet("E2E Business Flows");
  if (e2eSheet) {
    e2eSheet.eachRow((row, rowNumber) => {
      if (rowNumber === 1) return;
      const testCaseId = cellText(row.getCell(1).value).toUpperCase();
      if (!testCaseId) return;

      const title = cellText(row.getCell(2).value);
      const rolesRaw = cellText(row.getCell(3).value);
      const priority = cellText(row.getCell(4).value).toUpperCase() || "P0";
      const modulesRaw = cellText(row.getCell(5).value);
      const sequenceRaw = cellText(row.getCell(6).value);
      const assertionsRaw = cellText(row.getCell(7).value);

      const modulesCovered = modulesRaw
        .split(",")
        .map((m) => m.trim())
        .filter(Boolean);
      const steps = sequenceRaw
        .split("->")
        .map((s) => s.trim())
        .filter(Boolean);

      testCases.push({
        testCaseId,
        definitionVersion,
        ocpiVersion: "2.2.1",
        itemType: "E2E",
        module: "E2E Business Flows",
        modulesCovered,
        applicableRoles: parseRolesFromE2E(rolesRaw),
        interfaceType: "End-to-End",
        category: "E2E Flow",
        priority,
        severity: priorityToSeverity(priority),
        isBreakingIfFailed: priority === "P0",
        ...inferCertificationLevel(testCaseId, "E2E Business Flows", priority, "E2E Flow"),
        executionType: "SEMI_AUTOMATED",
        title,
        objective: `Validate end-to-end OCPI 2.2.1 business flow: ${title}.`,
        endpointSpec: `E2E (${modulesCovered.join(", ")})`,
        httpMethod: "FLOW",
        pathPattern: "",
        preconditions: ["Connectivity check passed and credentials registered"],
        testInput: sequenceRaw,
        requestTemplate: null,
        expectedHttp: "200 / 201",
        expectedOcpi: "1000",
        expectedResult: assertionsRaw,
        executionSteps: steps,
        validationRules: [{ type: "e2e_assertions", expected: assertionsRaw }],
        schemaRef: null,
        specReference: `OCPI 2.2.1 (${modulesCovered.join(", ")})`,
        dependencies: ["CRD-ALL-001"],
        rcaTemplate: buildCuratedRca(testCaseId, "E2E Business Flows", assertionsRaw, modulesCovered.join(", ")),
        sourceFile: path.basename(xlsxPath),
        sortOrder: sortOrder++,
        isActive: true,
      });
    });
  }

  return testCases;
}

async function generateSuiteJsonFromExcel(
  xlsxPath = DEFAULT_XLSX_PATH,
  outJsonPath = DEFAULT_JSON_PATH,
  definitionVersion = "1.0.0"
) {
  const testCases = await parseWorkbookToTestCases(xlsxPath, definitionVersion);
  fs.mkdirSync(path.dirname(outJsonPath), { recursive: true });
  const payload = {
    ocpiVersion: "2.2.1",
    definitionVersion,
    sourceFile: path.basename(xlsxPath),
    generatedAt: new Date().toISOString(),
    totalCount: testCases.length,
    moduleCount: testCases.filter((t) => t.itemType === "MODULE").length,
    e2eCount: testCases.filter((t) => t.itemType === "E2E").length,
    testCases,
  };
  fs.writeFileSync(outJsonPath, JSON.stringify(payload, null, 2), "utf8");
  return payload;
}

async function seedCatalogueFromJson(jsonPath = DEFAULT_JSON_PATH) {
  if (getConnectionStatus() !== "CONNECTED") return { seeded: 0, skipped: true };
  if (!fs.existsSync(jsonPath)) {
    if (fs.existsSync(DEFAULT_XLSX_PATH)) {
      await generateSuiteJsonFromExcel(DEFAULT_XLSX_PATH, jsonPath, "1.0.0");
    } else {
      return { seeded: 0, skipped: true };
    }
  }

  const raw = JSON.parse(fs.readFileSync(jsonPath, "utf8"));
  const cases = Array.isArray(raw.testCases) ? raw.testCases : [];
  if (!cases.length) return { seeded: 0 };

  const ops = cases.map((tc) => ({
    updateOne: {
      filter: {
        ocpiVersion: tc.ocpiVersion,
        testCaseId: tc.testCaseId,
        definitionVersion: tc.definitionVersion,
      },
      update: { $setOnInsert: tc },
      upsert: true,
    },
  }));

  const res = await CertTestCase.bulkWrite(ops, { ordered: false });
  const inserted = res.upsertedCount || 0;

  // Keep schemaRef & certificationLevel in sync on previously seeded records (without overwriting custom LEVEL_2/x-cih rules)
  const syncOps = cases.map((tc) => ({
    updateOne: {
      filter: {
        ocpiVersion: tc.ocpiVersion,
        testCaseId: tc.testCaseId,
        definitionVersion: tc.definitionVersion,
      },
      update: {
        $set: {
          schemaRef: tc.schemaRef,
          certificationLevel: tc.certificationLevel,
          isOptionalFeature: tc.isOptionalFeature,
        },
      },
    },
  }));
  if (syncOps.length) {
    await CertTestCase.bulkWrite(syncOps, { ordered: false });
  }

  if (inserted > 0) {
    console.log(`[Certification][Catalogue] Seeded ${inserted} OCPI 2.2.1 test cases into ocpi_certification_testcases.`);
  }
  return { seeded: inserted, totalInFile: cases.length };
}

async function listCatalogue(filters = {}) {
  const query = {};
  if (filters.ocpiVersion) query.ocpiVersion = filters.ocpiVersion;
  if (filters.module) query.module = filters.module;
  if (filters.itemType) query.itemType = filters.itemType;
  if (filters.priority) query.priority = filters.priority;
  if (filters.certificationLevel) query.certificationLevel = String(filters.certificationLevel).toUpperCase();
  if (filters.verificationStatus) {
    const vs = String(filters.verificationStatus).toUpperCase();
    if (vs === "PENDING") {
      query.$and = [...(query.$and || []), { $or: [{ verificationStatus: "PENDING" }, { verificationStatus: { $exists: false } }] }];
    } else {
      query.verificationStatus = vs;
    }
  }
  if (filters.executionType) query.executionType = filters.executionType;
  if (filters.isActive !== undefined) query.isActive = filters.isActive === "true" || filters.isActive === true;
  if (filters.role && filters.role !== "ALL") {
    query.applicableRoles = { $in: ["ALL", String(filters.role).toUpperCase()] };
  }
  if (filters.search) {
    const rx = new RegExp(String(filters.search).trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
    query.$or = [{ testCaseId: rx }, { title: rx }, { module: rx }, { endpointSpec: rx }];
  }
  return CertTestCase.find(query).sort({ sortOrder: 1, testCaseId: 1 }).lean();
}

async function getApplicableTestCasesForProject(project) {
  const role = String(project?.ocpiConfig?.role || "CPO").toUpperCase();
  const ocpiVersion = project?.ocpiConfig?.version || "2.2.1";
  const enabledModules = Array.isArray(project?.ocpiConfig?.enabledModules)
    ? project.ocpiConfig.enabledModules
    : null;
  const includeE2E = project?.ocpiConfig?.includeE2EFlows !== false;

  const query = {
    ocpiVersion,
    isActive: true,
    applicableRoles: { $in: ["ALL", role] },
  };

  if (!includeE2E) {
    query.itemType = "MODULE";
  }

  const all = await CertTestCase.find(query).sort({ sortOrder: 1, testCaseId: 1 }).lean();

  if (!enabledModules || !enabledModules.length) return all;

  return all.filter((tc) => {
    if (tc.itemType === "E2E") {
      return includeE2E;
    }
    return enabledModules.includes(tc.module);
  });
}

module.exports = {
  DEFAULT_XLSX_PATH,
  DEFAULT_JSON_PATH,
  parseWorkbookToTestCases,
  generateSuiteJsonFromExcel,
  seedCatalogueFromJson,
  listCatalogue,
  getApplicableTestCasesForProject,
};
