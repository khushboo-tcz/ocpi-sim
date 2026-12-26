const path = require("node:path");
const fs = require("node:fs");
const ExcelJS = require("exceljs");
const {
  MODULE_NAME_TO_IDENTIFIER,
  getOcpi221SpecMatrix,
  getOcpi221SubEndpoints,
  findImpactedTestCases,
} = require("../src/certification/services/certEndpointMatrixService");
const suite = require("../src/certification/suites/ocpi-2.2.1.json");

const OUTPUT_PATH = path.resolve(__dirname, "../docs/OCPI_2.2.1_Endpoint_Requirements.xlsx");

const COLORS = {
  headerFill: "FF1E293B",
  headerFont: "FFFFFFFF",
  accentFill: "FF0F766E",
  subHeaderFill: "FFE2E8F0",
  reqFill: "FFDCFCE7",
  reqFont: "FF166534",
  optFill: "FFDBEAFE",
  optFont: "FF1E40AF",
  naFill: "FFF1F5F9",
  naFont: "FF64748B",
  l1Fill: "FFFEF3C7",
  l1Font: "FF92400E",
  l3Fill: "FFE0F2FE",
  l3Font: "FF075985",
  border: "FFCBD5E1",
  zebra: "FFF8FAFC",
};

const THIN_BORDER = {
  top: { style: "thin", color: { argb: COLORS.border } },
  left: { style: "thin", color: { argb: COLORS.border } },
  bottom: { style: "thin", color: { argb: COLORS.border } },
  right: { style: "thin", color: { argb: COLORS.border } },
};

function styleHeaderRow(row) {
  row.height = 26;
  row.eachCell((cell) => {
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: COLORS.headerFill } };
    cell.font = { bold: true, color: { argb: COLORS.headerFont }, size: 10, name: "Calibri" };
    cell.alignment = { vertical: "middle", horizontal: "center", wrapText: true };
    cell.border = THIN_BORDER;
  });
}

function styleSpecBadgeCell(cell, spec) {
  const s = String(spec || "NA").toUpperCase();
  if (s === "REQ") {
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: COLORS.reqFill } };
    cell.font = { bold: true, color: { argb: COLORS.reqFont }, size: 10 };
  } else if (s === "OPT") {
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: COLORS.optFill } };
    cell.font = { bold: true, color: { argb: COLORS.optFont }, size: 10 };
  } else {
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: COLORS.naFill } };
    cell.font = { color: { argb: COLORS.naFont }, size: 10 };
    cell.value = "n/a";
  }
  cell.alignment = { vertical: "middle", horizontal: "center" };
  cell.border = THIN_BORDER;
}

function addTitleBanner(ws, title, subtitle, colCount) {
  ws.mergeCells(1, 1, 1, colCount);
  ws.mergeCells(2, 1, 2, colCount);
  const t = ws.getCell(1, 1);
  t.value = title;
  t.fill = { type: "pattern", pattern: "solid", fgColor: { argb: COLORS.accentFill } };
  t.font = { bold: true, color: { argb: "FFFFFFFF" }, size: 14, name: "Calibri" };
  t.alignment = { vertical: "middle", horizontal: "left", indent: 1 };
  ws.getRow(1).height = 30;

  const s = ws.getCell(2, 1);
  s.value = subtitle;
  s.fill = { type: "pattern", pattern: "solid", fgColor: { argb: COLORS.subHeaderFill } };
  s.font = { italic: true, color: { argb: "FF334155" }, size: 10, name: "Calibri" };
  s.alignment = { vertical: "middle", horizontal: "left", indent: 1, wrapText: true };
  ws.getRow(2).height = 22;
  ws.addRow([]);
}

function getRoleApplicableTests(role) {
  const r = String(role || "CPO").toUpperCase();
  return (suite.testCases || []).filter((tc) => {
    const roles = Array.isArray(tc.applicableRoles)
      ? tc.applicableRoles.map((x) => String(x || "").toUpperCase())
      : ["ALL"];
    return roles.includes("ALL") || roles.includes("BOTH") || roles.includes(r);
  });
}

function expectedHttpAndOcpiForSub(sd) {
  if (sd.method === "GET" && sd.path.includes("/tokens/{cc}/{pid}/{token_uid}")) {
    return "HTTP 200 (found, OCPI 1000) or HTTP 404 (unknown, valid OCPI error envelope)";
  }
  if (sd.method === "POST" && sd.path === "/cdrs") {
    return "HTTP 200/201, OCPI 1000 + Location header pointing to created CDR";
  }
  if (sd.method === "POST" && sd.module === "commands") {
    return "HTTP 200, OCPI 1000 + CommandResponse (then async CommandResult callback)";
  }
  if (sd.method === "GET") {
    return "HTTP 200 + valid OCPI envelope (status_code=1000, timestamp, data)";
  }
  if (sd.method === "DELETE") {
    return "HTTP 200 + valid OCPI envelope (status_code=1000) — never HTTP 200 masking error";
  }
  return "HTTP 200/201 + valid OCPI envelope (status_code=1000) — verify non-1000 errors are not ignored";
}

function buildOverviewSheet(wb) {
  const ws = wb.addWorksheet("Overview & Legend", { views: [{ showGridLines: true }] });
  addTitleBanner(
    ws,
    "ChargeRoam CertLab — OCPI 2.2.1 Endpoint & Method Requirements",
    "Generated directly from CertLab specification matrix (src/certification/services/certEndpointMatrixService.js) & 161-case OCPI 2.2.1 conformance suite.",
    4
  );

  const infoRows = [
    ["Document Purpose", "Pre-certification checklist & requirement matrix to validate whether a client's OCPI 2.2.1 endpoints and HTTP methods exist (before running the 161 conformance tests)."],
    ["OCPI Specification", "OCPI 2.2.1 (release-2.2.1-bugfixes)"],
    ["Supported Partner Roles", "CPO (Charge Point Operator), eMSP (e-Mobility Service Provider), HUB"],
    ["Generated On", new Date().toISOString()],
    ["Key Rule — HTTP 200 Errors", "NEVER assume HTTP 200 means PASS. Always inspect the JSON body for valid OCPI envelope (status_code=1000, timestamp, data). Non-1000 codes (2xxx/3xxx/4xxx) inside HTTP 200 are errors."],
    ["Key Rule — Separate from 161 Suite", "This checklist is independent of the 161 conformance test cases. Missing/unavailable endpoints map to impacted test case IDs in the 'Impacted Test Cases Map' tab so they can be marked N/A for that client only."],
  ];
  infoRows.forEach(([k, v]) => {
    const r = ws.addRow([k, v]);
    r.height = 28;
    ws.mergeCells(r.number, 2, r.number, 4);
    r.getCell(1).font = { bold: true, size: 10 };
    r.getCell(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFF1F5F9" } };
    r.getCell(1).alignment = { vertical: "middle", wrapText: true };
    r.getCell(1).border = THIN_BORDER;
    for (let c = 2; c <= 4; c++) {
      r.getCell(c).alignment = { vertical: "middle", wrapText: true };
      r.getCell(c).border = THIN_BORDER;
    }
  });

  ws.addRow([]);
  const lHdr = ws.addRow(["Code / Tag", "Meaning", "Applies To", "Certification Action"]);
  styleHeaderRow(lHdr);
  const legends = [
    ["REQ", "Mandatory per OCPI 2.2.1 specification", "Module & Sub-Endpoints", "Must exist & return valid OCPI envelope; missing fails Level 1"],
    ["OPT", "Optional / extended capability per OCPI 2.2.1", "Level 3 or optional commands", "Track availability; mark N/A if client does not implement"],
    ["n/a", "HTTP method not defined by OCPI 2.2.1 for this role", "Module Matrix", "Should return 405 Method Not Allowed if called"],
    ["LEVEL 1", "Core mandatory OCPI 2.2.1 certification modules", "Versions, Credentials, Locations, Tariffs, Tokens, Sessions, CDRs, Commands", "Required for Level 1 Certified"],
    ["LEVEL 3", "Optional extended modules", "Charging Profiles, Hub Client Info (for CPO/eMSP)", "Required only for Level 3 Certified"],
    ["★ Must Have", "Engineer-enforced prerequisite for this client", "Onboarding Sign-off Column", "Share in Client Gap List before test execution (e.g. tokens.PATCH)"],
  ];
  legends.forEach((vals) => {
    const r = ws.addRow(vals);
    r.height = 22;
    r.eachCell((cell, col) => {
      cell.border = THIN_BORDER;
      cell.alignment = { vertical: "middle", wrapText: true };
      if (col === 1 && ["REQ", "OPT", "n/a"].includes(vals[0])) {
        styleSpecBadgeCell(cell, vals[0] === "n/a" ? "NA" : vals[0]);
      } else if (col === 1) {
        cell.font = { bold: true };
      }
    });
  });

  ws.addRow([]);
  const sHdr = ws.addRow(["Sheet Name", "Role", "Contents", "Use Case"]);
  styleHeaderRow(sHdr);
  const toc = [
    ["CPO Module Matrix", "CPO", "10 modules × HTTP methods (GET/POST/PUT/PATCH/DELETE)", "Quick Level 1 vs Level 3 overview for CPO partner"],
    ["eMSP Module Matrix", "eMSP", "10 modules × HTTP methods (GET/POST/PUT/PATCH/DELETE)", "Quick Level 1 vs Level 3 overview for eMSP partner"],
    ["HUB Module Matrix", "HUB", "3 modules × HTTP methods", "Quick overview for HUB partner"],
    ["CPO Sub-Endpoints", "CPO", `${getOcpi221SubEndpoints("CPO").length} path-level endpoints (incl. all/single Location, EVSE, Connector, Commands)`, "Client pre-check sign-off & live response tracking"],
    ["eMSP Sub-Endpoints", "eMSP", `${getOcpi221SubEndpoints("EMSP").length} path-level endpoints (incl. 9 Location/EVSE/Connector push/patch/get)`, "Client pre-check sign-off & live response tracking"],
    ["HUB Sub-Endpoints", "HUB", `${getOcpi221SubEndpoints("HUB").length} path-level endpoints`, "Client pre-check sign-off"],
    ["Impacted Test Cases Map", "ALL", "Module + HTTP Method → exact Test Case IDs from 161-case suite", "Identify which tests become N/A when an endpoint is missing"],
  ];
  toc.forEach((vals) => {
    const r = ws.addRow(vals);
    r.height = 20;
    r.eachCell((cell) => {
      cell.border = THIN_BORDER;
      cell.alignment = { vertical: "middle", wrapText: true };
    });
  });

  ws.columns = [{ width: 28 }, { width: 32 }, { width: 48 }, { width: 44 }];
}

function buildModuleMatrixSheet(wb, role, sheetName) {
  const ws = wb.addWorksheet(sheetName, { views: [{ state: "frozen", ySplit: 4 }] });
  const modules = getOcpi221SpecMatrix(role);
  const roleTests = getRoleApplicableTests(role);

  const cols = [
    "Module",
    "Identifier",
    "Expected OCPI Role",
    "Cert Level",
    "GET",
    "POST",
    "PUT",
    "PATCH",
    "DELETE",
    "Method Descriptions (OCPI 2.2.1)",
    "Applicable Tests",
    "Client Available?",
    "Must Have?",
    "Remarks",
  ];
  addTitleBanner(
    ws,
    `OCPI 2.2.1 Module & HTTP Method Matrix — ${role}`,
    `Partner role: ${role} · Mandatory (REQ) vs Optional (OPT) vs Not Applicable (n/a). Fill 'Client Available?' & 'Must Have?' columns during onboarding.`,
    cols.length
  );

  const hdr = ws.addRow(cols);
  styleHeaderRow(hdr);

  modules.forEach((mod, i) => {
    const descLines = ["GET", "POST", "PUT", "PATCH", "DELETE"]
      .filter((v) => mod.methods[v] && mod.methods[v].spec !== "NA")
      .map((v) => `${v} (${mod.methods[v].spec}): ${mod.methods[v].desc}`);
    const impactedCount = findImpactedTestCases(roleTests, mod.identifier, "ALL").length;

    const r = ws.addRow([
      mod.label,
      mod.identifier,
      mod.expectedRole,
      mod.level.replace("_", " "),
      mod.methods.GET?.spec || "NA",
      mod.methods.POST?.spec || "NA",
      mod.methods.PUT?.spec || "NA",
      mod.methods.PATCH?.spec || "NA",
      mod.methods.DELETE?.spec || "NA",
      descLines.join("\n"),
      impactedCount,
      "",
      mod.level === "LEVEL_1" ? "Yes (L1)" : "",
      "",
    ]);
    r.height = Math.max(24, descLines.length * 14 + 6);
    const zebra = i % 2 === 1;
    r.eachCell((cell, col) => {
      cell.border = THIN_BORDER;
      cell.alignment = { vertical: "middle", wrapText: true, horizontal: col >= 3 && col <= 9 || col === 11 ? "center" : "left" };
      if (zebra && col <= 3) cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: COLORS.zebra } };
      if (col === 1) cell.font = { bold: true, size: 10 };
      if (col === 2) cell.font = { name: "Consolas", size: 9.5 };
      if (col === 4) {
        const isL1 = mod.level === "LEVEL_1";
        cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: isL1 ? COLORS.l1Fill : COLORS.l3Fill } };
        cell.font = { bold: true, color: { argb: isL1 ? COLORS.l1Font : COLORS.l3Font }, size: 9.5 };
      }
      if (col >= 5 && col <= 9) {
        styleSpecBadgeCell(cell, cell.value);
      }
    });

    // Dropdown validations
    r.getCell(12).dataValidation = {
      type: "list",
      allowBlank: true,
      formulae: ['"Yes,No,Partial,Pending"'],
    };
    r.getCell(13).dataValidation = {
      type: "list",
      allowBlank: true,
      formulae: ['"Yes (L1),★ Must Have,Optional,Not Required"'],
    };
  });

  ws.columns = [
    { width: 26 },
    { width: 17 },
    { width: 14 },
    { width: 11 },
    { width: 8 },
    { width: 8 },
    { width: 8 },
    { width: 8 },
    { width: 8 },
    { width: 58 },
    { width: 12 },
    { width: 15 },
    { width: 15 },
    { width: 26 },
  ];
}

function buildSubEndpointsSheet(wb, role, sheetName) {
  const ws = wb.addWorksheet(sheetName, { views: [{ state: "frozen", ySplit: 4 }] });
  const subs = getOcpi221SubEndpoints(role);
  const roleTests = getRoleApplicableTests(role);

  const cols = [
    "Pre-Check ID",
    "Module",
    "Cert Level",
    "HTTP Method",
    "OCPI 2.2.1 Path Pattern",
    "Endpoint Description",
    "Requirement",
    "Expected HTTP & OCPI Response",
    "Impacted Tests",
    "Must Have?",
    "Client Available?",
    "Observed HTTP / OCPI",
    "Client Gap / Remarks",
  ];
  addTitleBanner(
    ws,
    `OCPI 2.2.1 Sub-Endpoint Requirements — ${role}`,
    `Detailed path-level checklist for ${role} (includes list vs single object vs EVSE / connector / command endpoints). Verify HTTP 200 JSON bodies contain status_code=1000.`,
    cols.length
  );

  const hdr = ws.addRow(cols);
  styleHeaderRow(hdr);

  subs.forEach((sd, i) => {
    const impactedIds = findImpactedTestCases(roleTests, sd.module, sd.method).map((t) => t.testCaseId);
    const r = ws.addRow([
      sd.id,
      sd.module,
      sd.level.replace("_", " "),
      sd.method,
      sd.path,
      sd.label,
      sd.spec,
      expectedHttpAndOcpiForSub(sd),
      impactedIds.length ? `${impactedIds.length}: ${impactedIds.slice(0, 5).join(", ")}${impactedIds.length > 5 ? ` +${impactedIds.length - 5}` : ""}` : "0",
      sd.spec === "REQ" ? "Yes" : "",
      "",
      "",
      "",
    ]);
    r.height = 24;
    const zebra = i % 2 === 1;
    r.eachCell((cell, col) => {
      cell.border = THIN_BORDER;
      cell.alignment = {
        vertical: "middle",
        wrapText: true,
        horizontal: [3, 4, 7, 10, 11].includes(col) ? "center" : "left",
      };
      if (zebra && col <= 6) cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: COLORS.zebra } };
      if (col === 1 || col === 5) cell.font = { name: "Consolas", size: 9.5, bold: col === 1 };
      if (col === 3) {
        const isL1 = sd.level === "LEVEL_1";
        cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: isL1 ? COLORS.l1Fill : COLORS.l3Fill } };
        cell.font = { bold: true, color: { argb: isL1 ? COLORS.l1Font : COLORS.l3Font }, size: 9.5 };
      }
      if (col === 4) {
        cell.font = { bold: true, size: 9.5, color: { argb: "FF0F172A" } };
      }
      if (col === 7) styleSpecBadgeCell(cell, sd.spec);
    });

    r.getCell(10).dataValidation = {
      type: "list",
      allowBlank: true,
      formulae: ['"Yes,★ Must Have,Optional,Not Required"'],
    };
    r.getCell(11).dataValidation = {
      type: "list",
      allowBlank: true,
      formulae: ['"PASS (200+1000),FAIL (HTTP 200 Err),FAIL (Missing/404),Not Available (N/A),Pending"'],
    };
  });

  ws.autoFilter = { from: { row: 4, column: 1 }, to: { row: 4 + subs.length, column: cols.length } };
  ws.columns = [
    { width: 17 },
    { width: 16 },
    { width: 10 },
    { width: 11 },
    { width: 42 },
    { width: 32 },
    { width: 12 },
    { width: 38 },
    { width: 26 },
    { width: 14 },
    { width: 20 },
    { width: 20 },
    { width: 26 },
  ];
}

function buildImpactedMapSheet(wb) {
  const ws = wb.addWorksheet("Impacted Test Cases Map", { views: [{ state: "frozen", ySplit: 4 }] });
  const cols = [
    "Partner Role",
    "Module",
    "Module Identifier",
    "HTTP Method",
    "Spec Status",
    "Cert Level",
    "Impacted Count",
    "Impacted Test Case IDs (161-Case Suite)",
    "Action If Client Lacks Endpoint",
  ];
  addTitleBanner(
    ws,
    "Endpoint / Method → Impacted Test Cases Map (161-Case Suite)",
    "Reference mapping showing which conformance test cases cannot be executed if a client lacks a specific module or HTTP method.",
    cols.length
  );
  const hdr = ws.addRow(cols);
  styleHeaderRow(hdr);

  const idToName = {};
  for (const [name, id] of Object.entries(MODULE_NAME_TO_IDENTIFIER)) idToName[id] = name;

  let rowIdx = 0;
  for (const role of ["CPO", "EMSP"]) {
    const mods = getOcpi221SpecMatrix(role);
    const roleTests = getRoleApplicableTests(role);
    for (const mod of mods) {
      for (const verb of ["ALL", "GET", "POST", "PUT", "PATCH", "DELETE"]) {
        if (verb !== "ALL" && (!mod.methods[verb] || mod.methods[verb].spec === "NA")) continue;
        const impacted = findImpactedTestCases(roleTests, mod.identifier, verb);
        if (!impacted.length) continue;
        const spec = verb === "ALL" ? (mod.level === "LEVEL_1" ? "REQ" : "OPT") : mod.methods[verb].spec;
        const action =
          spec === "REQ"
            ? "Raise in Client Gap List (Level 1 blocker) — mark N/A only with explicit waiver."
            : "Optional capability — mark impacted tests NOT_APPLICABLE for this client only.";
        const r = ws.addRow([
          role,
          idToName[mod.identifier] || mod.identifier,
          mod.identifier,
          verb,
          spec,
          mod.level.replace("_", " "),
          impacted.length,
          impacted.map((t) => t.testCaseId).join(", "),
          action,
        ]);
        r.height = Math.max(22, Math.ceil(impacted.length / 7) * 14 + 6);
        r.eachCell((cell, col) => {
          cell.border = THIN_BORDER;
          cell.alignment = { vertical: "middle", wrapText: true, horizontal: [1, 4, 5, 6, 7].includes(col) ? "center" : "left" };
          if (rowIdx % 2 === 1 && col !== 5) cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: COLORS.zebra } };
          if (col === 5) styleSpecBadgeCell(cell, spec);
          if (col === 8) cell.font = { name: "Consolas", size: 9 };
        });
        rowIdx += 1;
      }
    }
  }

  ws.autoFilter = { from: { row: 4, column: 1 }, to: { row: 4 + rowIdx, column: cols.length } };
  ws.columns = [
    { width: 12 },
    { width: 18 },
    { width: 17 },
    { width: 12 },
    { width: 11 },
    { width: 11 },
    { width: 13 },
    { width: 56 },
    { width: 42 },
  ];
}

async function main() {
  fs.mkdirSync(path.dirname(OUTPUT_PATH), { recursive: true });
  const wb = new ExcelJS.Workbook();
  wb.creator = "ChargeRoam CertLab";
  wb.created = new Date();

  buildOverviewSheet(wb);
  buildModuleMatrixSheet(wb, "CPO", "CPO Module Matrix");
  buildModuleMatrixSheet(wb, "EMSP", "eMSP Module Matrix");
  buildModuleMatrixSheet(wb, "HUB", "HUB Module Matrix");
  buildSubEndpointsSheet(wb, "CPO", "CPO Sub-Endpoints");
  buildSubEndpointsSheet(wb, "EMSP", "eMSP Sub-Endpoints");
  buildSubEndpointsSheet(wb, "HUB", "HUB Sub-Endpoints");
  buildImpactedMapSheet(wb);

  await wb.xlsx.writeFile(OUTPUT_PATH);
  const stat = fs.statSync(OUTPUT_PATH);
  console.log(`Generated ${OUTPUT_PATH} (${stat.size} bytes, ${wb.worksheets.length} sheets)`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
