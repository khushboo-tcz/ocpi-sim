const crypto = require("node:crypto");
const CertExecution = require("../models/CertExecution");
const CertProject = require("../models/CertProject");
const CertTestCase = require("../models/CertTestCase");
const { buildOcpiHeaders, executeHttpRequest } = require("../engine/httpClient");
const { evaluateTestResult, getHeaderCI } = require("../engine/ruleValidator");
const {
  makePrefix,
  isoNow,
  buildValidLocation,
  buildValidSimpleTariff,
  buildValidComplexTariff,
  buildValidToken,
  buildValidSession,
  buildValidCdr,
  buildValidCredentials,
  buildClientInfo,
} = require("../engine/payloadBuilder");
const { getDecryptedAuthForExecution } = require("./certProjectService");
const { getApplicableTestCasesForProject } = require("./certCatalogueService");
const { getConfigValue } = require("./certConfigService");
const { calculateComplianceScore, DEFAULT_SCORING_CONFIG } = require("../utils/scoringUtil");
const { computeTestCaseEndpointImpact } = require("./certEndpointMatrixService");
const { getRawSchema, buildFieldComparison } = require("../engine/schemaValidator");

function resolveFieldComparisonForScoring(tc, ex) {
  const saved = ex?.findings?.fieldComparison;
  if (saved && typeof saved === "object" && saved.optionalTotal !== undefined) {
    return saved;
  }
  if (!ex?.response?.body || typeof ex.response.body !== "object" || !tc?.schemaRef) {
    return saved || null;
  }
  const sch = getRawSchema(tc.schemaRef);
  if (!sch) return saved || null;
  return buildFieldComparison(sch, ex.response.body, saved?.extraFields || []);
}

function generateExecutionId() {
  return `EXE-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;
}

function generateRunId() {
  return `RUN-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(2).toString("hex").toUpperCase()}`;
}

function getEndpointUrl(project, identifier, role = null) {
  const eps = project?.ocpiConfig?.discoveredEndpoints || [];
  let found = null;
  if (role) {
    found = eps.find(
      (e) => String(e.identifier).toLowerCase() === identifier.toLowerCase() && String(e.role).toUpperCase() === role.toUpperCase()
    );
  }
  if (!found) {
    found = eps.find((e) => String(e.identifier).toLowerCase() === identifier.toLowerCase());
  }
  if (found?.url) return found.url.replace(/\/+$/, "");

  const base = String(project?.ocpiConfig?.baseUrl || "").replace(/\/+$/, "");
  const ver = project?.ocpiConfig?.version || "2.2.1";
  if (identifier === "versions") return project?.ocpiConfig?.versionsUrl || `${base}/versions`;
  if (identifier === "credentials") return project?.ocpiConfig?.credentialsUrl || `${base}/${ver}/credentials`;
  return `${base}/${ver}/${identifier}`;
}

function buildSnapshot(tc) {
  return {
    title: tc.title,
    module: tc.module,
    definitionVersion: tc.definitionVersion,
    ocpiVersion: tc.ocpiVersion,
    category: tc.category,
    priority: tc.priority,
    severity: tc.severity,
    executionType: tc.executionType,
    interfaceType: tc.interfaceType,
    specReference: tc.specReference,
    expectedHttp: tc.expectedHttp,
    expectedOcpi: tc.expectedOcpi,
    expectedResult: tc.expectedResult,
    objective: tc.objective,
    itemType: tc.itemType,
  };
}

/**
 * Resolve concrete HTTP request spec for any automated/semi-automated test case.
 */
function buildRequestSpec(tc, project, auth, ctx = {}) {
  const cc = project.ocpiConfig.countryCode || "IN";
  const pid = project.ocpiConfig.partyId || "CLT";
  const prefix = makePrefix(project);
  const locId = ctx.locId || `${prefix}-LOC-1`;
  const evseUid = ctx.evseUid || `${locId}-EVSE1`;
  const connId = ctx.connId || "1";
  const tarId = ctx.tarId || `${prefix}-TAR-1`;
  const tokUid = ctx.tokUid || `${prefix}-TOK-1`;
  const sesId = ctx.sesId || `${prefix}-SES-1`;
  const cdrId = ctx.cdrId || `${prefix}-CDR-1`;

  const versionsUrl = getEndpointUrl(project, "versions");
  const ver = project.ocpiConfig.version || "2.2.1";
  const vDetailUrl =
    project.ocpiConfig.discoveredVersionDetailsUrl ||
    versionsUrl.replace(/\/versions\/?$/, `/${ver}/`);
  const credUrl = getEndpointUrl(project, "credentials");
  const locUrl = getEndpointUrl(project, "locations", project.ocpiConfig.role === "EMSP" ? "RECEIVER" : "SENDER");
  const tarUrl = getEndpointUrl(project, "tariffs", project.ocpiConfig.role === "EMSP" ? "RECEIVER" : "SENDER");
  const tokUrl = getEndpointUrl(project, "tokens", project.ocpiConfig.role === "CPO" ? "RECEIVER" : "SENDER");
  const sesUrl = getEndpointUrl(project, "sessions", project.ocpiConfig.role === "EMSP" ? "RECEIVER" : "SENDER");
  const cdrUrl = getEndpointUrl(project, "cdrs", project.ocpiConfig.role === "EMSP" ? "RECEIVER" : "SENDER");
  const cmdUrl = getEndpointUrl(project, "commands", project.ocpiConfig.role === "CPO" ? "RECEIVER" : "SENDER");
  const chpUrl = getEndpointUrl(project, "chargingprofiles", project.ocpiConfig.role === "CPO" ? "RECEIVER" : "SENDER");
  const hubUrl = getEndpointUrl(project, "hubclientinfo");

  const defaultHeaders = (opts = {}) =>
    buildOcpiHeaders({
      token: auth.activeToken,
      authScheme: auth.authScheme,
      tokenHeaderEncoding: auth.tokenHeaderEncoding,
      customHeaderName: auth.customHeaderName,
      customHeaderValue: auth.customHeaderValue,
      ...opts,
    });

  const callbackBase = (project.ocpiConfig.callbackBaseUrl || process.env.CERT_PUBLIC_BASE_URL || process.env.OCPI_BASE_URL || "").replace(/\/+$/, "");
  const cbUrl = `${callbackBase}/ocpi-cert/${project._id}/${project.ocpiConfig.callbackRunToken}`;
  const reqId = crypto.randomUUID();
  const corrId = crypto.randomUUID();
  const extraChecks = [];

  const id = tc.testCaseId;
  switch (id) {
    /* -------------------- Transport & Security -------------------- */
    case "TRN-ALL-001":
      return { method: "GET", url: versionsUrl, headers: defaultHeaders(), extraChecks };
    case "TRN-ALL-002":
      return { method: "GET", url: versionsUrl, headers: defaultHeaders({ omitAuthorization: true }), extraChecks };
    case "TRN-ALL-003":
      return { method: "GET", url: versionsUrl, headers: defaultHeaders({ token: "invalid_certification_token" }), extraChecks };
    case "TRN-ALL-004":
      return { method: "GET", url: versionsUrl, headers: defaultHeaders({ rawAuthorization: "Token plain-raw-token" }), extraChecks };
    case "TRN-ALL-005":
      return { method: "GET", url: versionsUrl, headers: defaultHeaders({ authScheme: "Bearer" }), extraChecks };
    case "TRN-ALL-006":
      return {
        method: "GET",
        url: project.ocpiConfig.role === "EMSP" ? tokUrl : locUrl,
        headers: defaultHeaders({ requestId: reqId, correlationId: corrId }),
        postCheck: (res) => {
          const er = getHeaderCI(res.response.rawHeaders, "x-request-id");
          const ec = getHeaderCI(res.response.rawHeaders, "x-correlation-id");
          return [
            {
              rule: "X-Request-ID Echoed",
              status: er === reqId ? "PASS" : "FAIL",
              expected: reqId,
              actual: er || "missing",
              message: er === reqId ? "X-Request-ID matched." : "Response did not echo X-Request-ID header.",
            },
            {
              rule: "X-Correlation-ID Echoed",
              status: ec === corrId ? "PASS" : "FAIL",
              expected: corrId,
              actual: ec || "missing",
              message: ec === corrId ? "X-Correlation-ID matched." : "Response did not echo X-Correlation-ID header.",
            },
          ];
        },
      };
    case "TRN-ALL-007":
      return {
        method: "GET",
        url: project.ocpiConfig.role === "EMSP" ? tokUrl : locUrl,
        headers: defaultHeaders({ includeTracing: false }),
      };
    case "TRN-ALL-008":
      return { method: "GET", url: versionsUrl, headers: defaultHeaders() };
    case "TRN-ALL-009":
      return {
        method: "POST",
        url: project.ocpiConfig.role === "EMSP" ? cdrUrl : `${cmdUrl}/START_SESSION`,
        headers: defaultHeaders(),
        rawBody: '{ "id": ',
      };
    case "TRN-ALL-010":
      return { method: "DELETE", url: versionsUrl, headers: defaultHeaders() };
    case "TRN-ALL-011":
      return {
        method: "GET",
        url: `${project.ocpiConfig.baseUrl.replace(/\/+$/, "")}/${ver}/unknown_module`,
        headers: defaultHeaders(),
      };
    case "TRN-ALL-012":
      return {
        method: "GET",
        url: project.ocpiConfig.role === "EMSP" ? tokUrl : locUrl,
        headers: defaultHeaders({
          routingHeaders: {
            "OCPI-from-country-code": "IN",
            "OCPI-from-party-id": "CRT",
            "OCPI-to-country-code": cc,
            "OCPI-to-party-id": pid,
          },
        }),
      };
    case "TRN-ALL-013":
      return { method: "GET", url: versionsUrl, headers: defaultHeaders() };
    case "TRN-ALL-014":
      return {
        method: "GET",
        url: `${project.ocpiConfig.role === "EMSP" ? tokUrl : locUrl}?offset=0&limit=2`,
        headers: defaultHeaders(),
        postCheck: (res) => {
          const total = getHeaderCI(res.response.rawHeaders, "x-total-count");
          const limit = getHeaderCI(res.response.rawHeaders, "x-limit");
          const link = getHeaderCI(res.response.rawHeaders, "link");
          const totalNum = Number(total);
          const checks = [
            { rule: "X-Total-Count Header", status: total !== undefined ? "PASS" : "FAIL", expected: "present", actual: total ?? "missing", message: total !== undefined ? `X-Total-Count=${total}` : "Missing X-Total-Count header." },
            { rule: "X-Limit Header", status: limit !== undefined ? "PASS" : "FAIL", expected: "present", actual: limit ?? "missing", message: limit !== undefined ? `X-Limit=${limit}` : "Missing X-Limit header." },
          ];
          if (Number.isFinite(totalNum) && totalNum > 2) {
            checks.push({
              rule: "Link rel=\"next\" Header",
              status: link && /rel=["']?next["']?/i.test(String(link)) ? "PASS" : "FAIL",
              expected: 'Link: <...>; rel="next"',
              actual: link || "missing",
              message: link ? "Link header present." : "Missing Link rel=\"next\" header when more records exist.",
            });
          } else {
            checks.push({
              rule: "Pagination Precondition (>2 records)",
              status: "INFO",
              message: `Dataset has ${total ?? "unknown"} record(s); add >2 records to verify intermediate Link header.`,
            });
          }
          return checks;
        },
      };
    case "TRN-ALL-015":
      return {
        method: "GET",
        url: `${project.ocpiConfig.role === "EMSP" ? tokUrl : locUrl}?offset=9999&limit=10`,
        headers: defaultHeaders(),
        postCheck: (res) => {
          const link = getHeaderCI(res.response.rawHeaders, "link");
          const hasNext = Boolean(link && /rel=["']?next["']?/i.test(String(link)));
          return [{
            rule: "Final Page Omits Link rel=\"next\"",
            status: !hasNext ? "PASS" : "FAIL",
            expected: "omitted",
            actual: link || "omitted",
            message: !hasNext ? "Link rel=\"next\" properly omitted on final page." : "Link rel=\"next\" must be omitted on final page.",
          }];
        },
      };
    case "TRN-ALL-016":
      return {
        method: "GET",
        url: `${project.ocpiConfig.role === "EMSP" ? tokUrl : locUrl}?date_from=${encodeURIComponent(isoNow(-30 * 86400000))}&date_to=${encodeURIComponent(isoNow())}`,
        headers: defaultHeaders(),
      };
    case "TRN-ALL-017":
      return {
        method: "GET",
        url: `${project.ocpiConfig.role === "EMSP" ? tokUrl : locUrl}?offset=-1&limit=abc&date_from=bad`,
        headers: defaultHeaders(),
      };
    case "TRN-ALL-018":
      return {
        method: "GET",
        url: `${project.ocpiConfig.role === "EMSP" ? tokUrl : locUrl}`,
        headers: defaultHeaders(),
      };

    /* -------------------- Versions -------------------- */
    case "VER-ALL-001":
    case "VER-ALL-005":
      return {
        method: "GET",
        url: versionsUrl,
        headers: id === "VER-ALL-005" ? defaultHeaders({ token: "invalid_ver_token" }) : defaultHeaders(),
      };
    case "VER-ALL-002":
    case "VER-ALL-003":
    case "VER-ALL-004":
    case "VER-ALL-007":
      return {
        method: "GET",
        url: vDetailUrl,
        headers: defaultHeaders(),
        postCheck: (res) => {
          const eps = res.response.body?.data?.endpoints;
          if (!Array.isArray(eps)) return [];
          if (id === "VER-ALL-003") {
            const ok = eps.some((e) => e.identifier === "credentials");
            return [{ rule: "Credentials Endpoint Advertised", status: ok ? "PASS" : "FAIL", expected: "identifier: credentials", actual: ok ? "present" : "missing", message: ok ? "credentials endpoint advertised." : "Mandatory credentials endpoint is missing." }];
          }
          if (id === "VER-ALL-004") {
            const sutRole = String(project.ocpiConfig.role || "CPO").toUpperCase();
            const expectedMap =
              sutRole === "CPO"
                ? { locations: "SENDER", tariffs: "SENDER", sessions: "SENDER", cdrs: "SENDER", tokens: "RECEIVER", commands: "RECEIVER" }
                : sutRole === "EMSP"
                ? { locations: "RECEIVER", tariffs: "RECEIVER", sessions: "RECEIVER", cdrs: "RECEIVER", tokens: "SENDER", commands: "SENDER" }
                : {};
            const mismatches = [];
            for (const [modName, expRole] of Object.entries(expectedMap)) {
              const ok = eps.some((e) => e.identifier === modName && e.role === expRole);
              if (!ok) mismatches.push(`${modName}:${expRole}`);
            }
            return [{
              rule: `Role-Specific Interfaces (${sutRole})`,
              status: mismatches.length === 0 ? "PASS" : "FAIL",
              expected: Object.entries(expectedMap).map(([k, v]) => `${k}:${v}`).join(", "),
              actual: eps.map((e) => `${e.identifier}:${e.role}`).join(", "),
              message: mismatches.length === 0
                ? `All ${sutRole} module interfaces advertise accurate SENDER/RECEIVER roles.`
                : `Missing or mismatched ${sutRole} interface(s): ${mismatches.join(", ")}`,
            }];
          }
          if (id === "VER-ALL-007") {
            const bad = eps.filter((e) => {
              try { const u = new URL(e.url); return !["http:", "https:"].includes(u.protocol); } catch { return true; }
            });
            return [{ rule: "Absolute Endpoint URLs", status: bad.length === 0 ? "PASS" : "FAIL", expected: "Valid http(s) URLs", actual: bad.length ? bad.map((b) => b.url).join(", ") : "all valid", message: bad.length === 0 ? "All endpoint URLs are valid absolute URLs." : `${bad.length} invalid URL(s) found.` }];
          }
          return [];
        },
      };
    case "VER-ALL-006":
      return {
        method: "GET",
        url: versionsUrl.replace(/\/versions\/?$/, "/9.9.9/"),
        headers: defaultHeaders(),
      };

    /* -------------------- Credentials -------------------- */
    case "CRD-ALL-001":
      return {
        method: "POST",
        url: credUrl,
        headers: defaultHeaders({ token: auth.tokenA || auth.activeToken }),
        data: buildValidCredentials({
          tokenB: auth.tokenB || "CRT-TOKEN-B-TEMP",
          versionsUrl: `${cbUrl}/versions`,
          countryCode: "IN",
          partyId: "CRT",
        }),
      };
    case "CRD-ALL-002":
    case "CRD-ALL-014":
      return { method: "GET", url: credUrl, headers: defaultHeaders() };
    case "CRD-ALL-003":
    case "CRD-ALL-004":
      return {
        method: "PUT",
        url: credUrl,
        headers: defaultHeaders(),
        data: buildValidCredentials({
          tokenB: auth.tokenB || "CRT-TOKEN-B2-TEMP",
          versionsUrl: `${cbUrl}/versions`,
          countryCode: "IN",
          partyId: "CRT",
        }),
      };
    case "CRD-ALL-005":
      return { method: "DELETE", url: credUrl, headers: defaultHeaders() };
    case "CRD-ALL-006":
      return { method: "GET", url: versionsUrl, headers: defaultHeaders({ token: auth.tokenA || "revoked-token-a" }) };
    case "CRD-ALL-007":
      return { method: "POST", url: credUrl, headers: defaultHeaders(), data: buildValidCredentials({ tokenB: "TMP", versionsUrl: `${cbUrl}/versions` }) };
    case "CRD-ALL-008":
      return { method: "PUT", url: credUrl, headers: defaultHeaders({ token: auth.tokenA || "unreg-token-a" }), data: buildValidCredentials({ tokenB: "TMP", versionsUrl: `${cbUrl}/versions` }) };
    case "CRD-ALL-009":
      return { method: "DELETE", url: credUrl, headers: defaultHeaders({ token: auth.tokenA || "unreg-token-a" }) };
    case "CRD-ALL-010":
      return { method: "POST", url: credUrl, headers: defaultHeaders({ token: auth.tokenA || auth.activeToken }), data: buildValidCredentials({ tokenB: "TMP", versionsUrl: "http://127.0.0.1:1/unreachable-ocpi/versions" }) };
    case "CRD-ALL-011":
      return { method: "POST", url: credUrl, headers: defaultHeaders({ token: auth.tokenA || auth.activeToken }), data: buildValidCredentials({ tokenB: "TMP", versionsUrl: `${cbUrl}/only-211/versions` }) };
    case "CRD-ALL-012":
      return { method: "POST", url: credUrl, headers: defaultHeaders({ token: auth.tokenA || auth.activeToken }), data: { token: "TMP", url: `${cbUrl}/versions`, roles: [] } };
    case "CRD-ALL-013":
      return { method: "POST", url: credUrl, headers: defaultHeaders({ token: auth.tokenA || auth.activeToken }), data: { token: "TMP", url: `${cbUrl}/versions`, roles: [{ role: "UNKNOWN_ROLE", party_id: "CRT", country_code: "IN", business_details: { name: "Test" } }] } };

    /* -------------------- Locations -------------------- */
    case "LOC-CPO-001":
    case "LOC-CPO-009":
    case "LOC-CPO-010":
      return { method: "GET", url: `${locUrl}?offset=0&limit=5`, headers: defaultHeaders() };
    case "LOC-CPO-002":
      return { method: "GET", url: `${locUrl}?date_from=${encodeURIComponent(isoNow(-30 * 86400000))}&date_to=${encodeURIComponent(isoNow())}`, headers: defaultHeaders() };
    case "LOC-CPO-003":
      return { method: "GET", url: `${locUrl}/${locId}`, headers: defaultHeaders() };
    case "LOC-CPO-004":
      return { method: "GET", url: `${locUrl}/${locId}/${evseUid}`, headers: defaultHeaders() };
    case "LOC-CPO-005":
      return { method: "GET", url: `${locUrl}/${locId}/${evseUid}/${connId}`, headers: defaultHeaders() };
    case "LOC-CPO-006":
      return { method: "GET", url: `${locUrl}/NON_EXISTENT_LOC`, headers: defaultHeaders() };
    case "LOC-CPO-007":
      return { method: "GET", url: `${locUrl}/${locId}/NON_EXISTENT_EVSE`, headers: defaultHeaders() };
    case "LOC-CPO-008":
      return { method: "GET", url: `${locUrl}/${locId}/${evseUid}/NON_EXISTENT_CONN`, headers: defaultHeaders() };
    case "LOC-EMSP-001":
    case "LOC-EMSP-003": {
      const payload = buildValidLocation({ countryCode: "IN", partyId: "CRT", id: locId });
      if (id === "LOC-EMSP-003") payload.name = "Updated OCPI Certification Station";
      return { method: "PUT", url: `${locUrl}/IN/CRT/${locId}`, headers: defaultHeaders(), data: payload };
    }
    case "LOC-EMSP-002":
      return { method: "GET", url: `${locUrl}/IN/CRT/${locId}`, headers: defaultHeaders() };
    case "LOC-EMSP-004":
      return { method: "PATCH", url: `${locUrl}/IN/CRT/${locId}`, headers: defaultHeaders(), data: { name: "Patched Cert Station", last_updated: isoNow() } };
    case "LOC-EMSP-005":
      return { method: "PUT", url: `${locUrl}/IN/CRT/${locId}/${evseUid}`, headers: defaultHeaders(), data: buildValidLocation({ countryCode: "IN", partyId: "CRT", id: locId }).evses[0] };
    case "LOC-EMSP-006":
      return { method: "PATCH", url: `${locUrl}/IN/CRT/${locId}/${evseUid}`, headers: defaultHeaders(), data: { status: "CHARGING", last_updated: isoNow() } };
    case "LOC-EMSP-007":
      return { method: "PUT", url: `${locUrl}/IN/CRT/${locId}/${evseUid}/${connId}`, headers: defaultHeaders(), data: buildValidLocation({ countryCode: "IN", partyId: "CRT", id: locId }).evses[0].connectors[0] };
    case "LOC-EMSP-008":
      return { method: "PATCH", url: `${locUrl}/IN/CRT/${locId}/${evseUid}/${connId}`, headers: defaultHeaders(), data: { tariff_ids: ["CRT-TAR-2"], last_updated: isoNow() } };
    case "LOC-EMSP-009":
      return { method: "GET", url: `${locUrl}/IN/CRT/${locId}/${evseUid}/${connId}`, headers: defaultHeaders() };
    case "LOC-EMSP-010":
      return { method: "PATCH", url: `${locUrl}/IN/CRT/UNKNOWN_CERT_LOC`, headers: defaultHeaders(), data: { name: "Ghost", last_updated: isoNow() } };
    case "LOC-EMSP-011":
      return { method: "PUT", url: `${locUrl}/IN/CRT/LOC_A`, headers: defaultHeaders(), data: buildValidLocation({ countryCode: "IN", partyId: "CRT", id: "LOC_B" }) };
    case "LOC-EMSP-012": {
      const bad = buildValidLocation({ countryCode: "IN", partyId: "CRT", id: `${prefix}-BADLOC` });
      bad.country = "IN"; // alpha-2 instead of alpha-3
      return { method: "PUT", url: `${locUrl}/IN/CRT/${prefix}-BADLOC`, headers: defaultHeaders(), data: bad };
    }
    case "LOC-EMSP-013":
      return { method: "PATCH", url: `${locUrl}/IN/CRT/${locId}/${evseUid}`, headers: defaultHeaders(), data: { status: "CHARGING" } };
    case "LOC-EMSP-014": {
      const bad = buildValidLocation({ countryCode: "IN", partyId: "CRT", id: `${prefix}-BADENUM` });
      bad.evses[0].status = "BROKEN";
      bad.evses[0].connectors[0].standard = "USB_C";
      return { method: "PUT", url: `${locUrl}/IN/CRT/${prefix}-BADENUM`, headers: defaultHeaders(), data: bad };
    }

    /* -------------------- Tariffs -------------------- */
    case "TAR-CPO-001":
    case "TAR-CPO-003":
    case "TAR-CPO-004":
      return { method: "GET", url: `${tarUrl}?offset=0&limit=10`, headers: defaultHeaders() };
    case "TAR-CPO-002":
      return { method: "GET", url: `${tarUrl}?date_from=${encodeURIComponent(isoNow(-30 * 86400000))}&date_to=${encodeURIComponent(isoNow())}`, headers: defaultHeaders() };
    case "TAR-EMSP-001":
      return { method: "PUT", url: `${tarUrl}/IN/CRT/${tarId}`, headers: defaultHeaders(), data: buildValidSimpleTariff({ countryCode: "IN", partyId: "CRT", id: tarId }) };
    case "TAR-EMSP-002":
      return { method: "PUT", url: `${tarUrl}/IN/CRT/${tarId}-CMPX`, headers: defaultHeaders(), data: buildValidComplexTariff({ countryCode: "IN", partyId: "CRT", id: `${tarId}-CMPX` }) };
    case "TAR-EMSP-003":
      return { method: "GET", url: `${tarUrl}/IN/CRT/${tarId}`, headers: defaultHeaders() };
    case "TAR-EMSP-004": {
      const t = buildValidSimpleTariff({ countryCode: "IN", partyId: "CRT", id: tarId });
      t.elements[0].price_components[0].price = 19.5;
      return { method: "PUT", url: `${tarUrl}/IN/CRT/${tarId}`, headers: defaultHeaders(), data: t };
    }
    case "TAR-EMSP-005":
      return { method: "DELETE", url: `${tarUrl}/IN/CRT/${tarId}`, headers: defaultHeaders() };
    case "TAR-EMSP-006":
      return { method: "DELETE", url: `${tarUrl}/IN/CRT/UNKNOWN_TARIFF`, headers: defaultHeaders() };
    case "TAR-EMSP-007": {
      const t = buildValidSimpleTariff({ countryCode: "IN", partyId: "CRT", id: `${tarId}-BAD` });
      t.elements = [];
      return { method: "PUT", url: `${tarUrl}/IN/CRT/${tarId}-BAD`, headers: defaultHeaders(), data: t };
    }
    case "TAR-EMSP-008": {
      const t = buildValidSimpleTariff({ countryCode: "IN", partyId: "CRT", id: `${tarId}-STEP` });
      t.elements[0].price_components[0].step_size = 0;
      return { method: "PUT", url: `${tarUrl}/IN/CRT/${tarId}-STEP`, headers: defaultHeaders(), data: t };
    }
    case "TAR-EMSP-009": {
      const t = buildValidSimpleTariff({ countryCode: "IN", partyId: "CRT", id: `${tarId}-CUR` });
      t.currency = "INVALID";
      return { method: "PUT", url: `${tarUrl}/IN/CRT/${tarId}-CUR`, headers: defaultHeaders(), data: t };
    }
    case "TAR-EMSP-010":
      return { method: "PUT", url: `${tarUrl}/IN/CRT/TAR_1`, headers: defaultHeaders(), data: buildValidSimpleTariff({ countryCode: "IN", partyId: "CRT", id: "TAR_2" }) };

    /* -------------------- Tokens -------------------- */
    case "TOK-EMSP-001":
      return { method: "GET", url: `${tokUrl}?offset=0&limit=10`, headers: defaultHeaders() };
    case "TOK-EMSP-002":
      return { method: "GET", url: `${tokUrl}?date_from=${encodeURIComponent(isoNow(-30 * 86400000))}&date_to=${encodeURIComponent(isoNow())}`, headers: defaultHeaders() };
    case "TOK-EMSP-003":
      return { method: "POST", url: `${tokUrl}/${tokUid}/authorize?type=RFID`, headers: defaultHeaders(), data: { location_id: locId, evse_uids: [evseUid] } };
    case "TOK-EMSP-004":
      return { method: "POST", url: `${tokUrl}/${tokUid}/authorize`, headers: defaultHeaders(), data: {} };
    case "TOK-EMSP-005":
      return { method: "POST", url: `${tokUrl}/BLOCKED_CERT_TOK/authorize?type=RFID`, headers: defaultHeaders(), data: {} };
    case "TOK-EMSP-006":
      return { method: "POST", url: `${tokUrl}/${tokUid}/authorize?type=RFID`, headers: defaultHeaders(), data: { location_id: locId, evse_uids: [evseUid] } };
    case "TOK-EMSP-007":
      return { method: "POST", url: `${tokUrl}/UNKNOWN_CERT_UID/authorize`, headers: defaultHeaders(), data: {} };
    case "TOK-EMSP-008":
      return { method: "POST", url: `${tokUrl}/${tokUid}/authorize?type=INVALID`, headers: defaultHeaders(), data: {} };
    case "TOK-CPO-001":
      return { method: "PUT", url: `${tokUrl}/IN/CRT/${tokUid}?type=RFID`, headers: defaultHeaders(), data: buildValidToken({ countryCode: "IN", partyId: "CRT", uid: tokUid, type: "RFID" }) };
    case "TOK-CPO-002":
      return { method: "PUT", url: `${tokUrl}/IN/CRT/${tokUid}?type=APP_USER`, headers: defaultHeaders(), data: buildValidToken({ countryCode: "IN", partyId: "CRT", uid: tokUid, type: "APP_USER" }) };
    case "TOK-CPO-003":
      return { method: "GET", url: `${tokUrl}/IN/CRT/${tokUid}?type=RFID`, headers: defaultHeaders() };
    case "TOK-CPO-004":
      return { method: "PATCH", url: `${tokUrl}/IN/CRT/${tokUid}?type=RFID`, headers: defaultHeaders(), data: { valid: false, whitelist: "NEVER", last_updated: isoNow() } };
    case "TOK-CPO-005":
      return { method: "GET", url: `${tokUrl}/IN/CRT/UNKNOWN_CERT_TOK`, headers: defaultHeaders() };
    case "TOK-CPO-006":
      return { method: "PATCH", url: `${tokUrl}/IN/CRT/UNKNOWN_CERT_TOK`, headers: defaultHeaders(), data: { valid: false, last_updated: isoNow() } };
    case "TOK-CPO-007":
      return { method: "PUT", url: `${tokUrl}/IN/CRT/${tokUid}-BAD?type=RFID`, headers: defaultHeaders(), data: { country_code: "IN", party_id: "CRT", uid: `${tokUid}-BAD`, type: "RFID", last_updated: isoNow() } };
    case "TOK-CPO-008":
      return { method: "PUT", url: `${tokUrl}/IN/CRT/${tokUid}?type=APP_USER`, headers: defaultHeaders(), data: buildValidToken({ countryCode: "IN", partyId: "CRT", uid: tokUid, type: "RFID" }) };

    /* -------------------- Sessions -------------------- */
    case "SES-CPO-001":
      return { method: "GET", url: `${sesUrl}?date_from=${encodeURIComponent(isoNow(-30 * 86400000))}`, headers: defaultHeaders() };
    case "SES-CPO-002":
      return { method: "GET", url: `${sesUrl}?date_from=${encodeURIComponent(isoNow(-30 * 86400000))}&date_to=${encodeURIComponent(isoNow())}`, headers: defaultHeaders() };
    case "SES-CPO-003":
      return { method: "GET", url: sesUrl, headers: defaultHeaders() };
    case "SES-CPO-004":
      return { method: "PUT", url: `${sesUrl}/${sesId}/charging_preferences`, headers: defaultHeaders(), data: { profile_type: "CHEAP", departure_time: isoNow(4 * 3600000), energy_need: 20 } };
    case "SES-CPO-005":
      return { method: "PUT", url: `${sesUrl}/UNKNOWN_SES/charging_preferences`, headers: defaultHeaders(), data: { profile_type: "CHEAP", energy_need: 10 } };
    case "SES-EMSP-001":
    case "SES-EMSP-005":
      return { method: "PUT", url: `${sesUrl}/IN/CRT/${sesId}`, headers: defaultHeaders(), data: buildValidSession({ countryCode: "IN", partyId: "CRT", id: sesId, locationId: locId, evseUid, connectorId: connId }) };
    case "SES-EMSP-002":
      return { method: "GET", url: `${sesUrl}/IN/CRT/${sesId}`, headers: defaultHeaders() };
    case "SES-EMSP-003":
      return { method: "PATCH", url: `${sesUrl}/IN/CRT/${sesId}`, headers: defaultHeaders(), data: { kwh: 9.25, total_cost: { excl_vat: 138.75, incl_vat: 163.73 }, last_updated: isoNow() } };
    case "SES-EMSP-004":
      return { method: "PATCH", url: `${sesUrl}/IN/CRT/${sesId}`, headers: defaultHeaders(), data: { status: "COMPLETED", end_date_time: isoNow(), kwh: 10.0, last_updated: isoNow() } };
    case "SES-EMSP-006":
      return { method: "PATCH", url: `${sesUrl}/IN/CRT/UNKNOWN_SES`, headers: defaultHeaders(), data: { kwh: 2.0, last_updated: isoNow() } };
    case "SES-EMSP-007":
      return { method: "PATCH", url: `${sesUrl}/IN/CRT/${sesId}`, headers: defaultHeaders(), data: { kwh: -2.5, last_updated: isoNow() } };
    case "SES-EMSP-008": {
      const s = buildValidSession({ countryCode: "IN", partyId: "CRT", id: `${sesId}-INV` });
      s.start_date_time = isoNow();
      s.end_date_time = isoNow(-3600000);
      return { method: "PUT", url: `${sesUrl}/IN/CRT/${sesId}-INV`, headers: defaultHeaders(), data: s };
    }
    case "SES-EMSP-009":
      return { method: "PATCH", url: `${sesUrl}/IN/CRT/${sesId}`, headers: defaultHeaders(), data: { kwh: 5.0 } };
    case "SES-EMSP-010":
      return { method: "PUT", url: `${sesUrl}/IN/CRT/SES_1`, headers: defaultHeaders(), data: buildValidSession({ countryCode: "IN", partyId: "CRT", id: "SES_2" }) };

    /* -------------------- CDRs -------------------- */
    case "CDR-CPO-001":
    case "CDR-CPO-003":
      return { method: "GET", url: `${cdrUrl}?offset=0&limit=10`, headers: defaultHeaders() };
    case "CDR-CPO-002":
      return { method: "GET", url: `${cdrUrl}?date_from=${encodeURIComponent(isoNow(-30 * 86400000))}&date_to=${encodeURIComponent(isoNow())}`, headers: defaultHeaders() };
    case "CDR-EMSP-001":
    case "CDR-EMSP-003":
      return {
        method: "POST",
        url: cdrUrl,
        headers: defaultHeaders(),
        data: buildValidCdr({ countryCode: "IN", partyId: "CRT", id: id === "CDR-EMSP-003" ? `${cdrId}-VAT` : cdrId, sessionId: sesId }),
        postCheck: (res) => {
          const loc = getHeaderCI(res.response.rawHeaders, "location");
          return [{
            rule: "HTTP Location Header Returned",
            status: loc ? "PASS" : "FAIL",
            expected: "Absolute URL pointing to created CDR",
            actual: loc || "missing",
            message: loc ? `Location header returned: ${loc}` : "POST /cdrs MUST return HTTP Location header pointing to created CDR.",
          }];
        },
      };
    case "CDR-EMSP-002":
      return { method: "GET", url: `${cdrUrl}/${cdrId}`, headers: defaultHeaders() };
    case "CDR-EMSP-004":
      return { method: "POST", url: cdrUrl, headers: defaultHeaders(), data: buildValidCdr({ countryCode: "IN", partyId: "CRT", id: `${cdrId}-CR`, sessionId: sesId, credit: true, creditReferenceId: cdrId }) };
    case "CDR-EMSP-005":
      return { method: "POST", url: cdrUrl, headers: defaultHeaders(), data: buildValidCdr({ countryCode: "IN", partyId: "CRT", id: `${cdrId}-SIG`, sessionId: sesId, includeSignedData: true }) };
    case "CDR-EMSP-006":
      return { method: "GET", url: `${cdrUrl}/UNKNOWN_CDR`, headers: defaultHeaders() };
    case "CDR-EMSP-007":
      return { method: "POST", url: cdrUrl, headers: defaultHeaders(), data: buildValidCdr({ countryCode: "IN", partyId: "CRT", id: cdrId, sessionId: sesId }) };
    case "CDR-EMSP-008": {
      const c = buildValidCdr({ countryCode: "IN", partyId: "CRT", id: `${cdrId}-MISS` });
      delete c.cdr_location;
      delete c.cdr_token;
      return { method: "POST", url: cdrUrl, headers: defaultHeaders(), data: c };
    }
    case "CDR-EMSP-009": {
      const c = buildValidCdr({ countryCode: "IN", partyId: "CRT", id: `${cdrId}-EMPTY` });
      c.charging_periods = [];
      return { method: "POST", url: cdrUrl, headers: defaultHeaders(), data: c };
    }
    case "CDR-EMSP-010":
      return { method: "POST", url: cdrUrl, headers: defaultHeaders(), data: buildValidCdr({ countryCode: "IN", partyId: "CRT", id: `${cdrId}-CRBAD`, credit: true }) };
    case "CDR-EMSP-011": {
      const c = buildValidCdr({ countryCode: "IN", partyId: "CRT", id: `${cdrId}-INVTIME` });
      c.start_date_time = isoNow();
      c.end_date_time = isoNow(-3600000);
      return { method: "POST", url: cdrUrl, headers: defaultHeaders(), data: c };
    }

    /* -------------------- Commands -------------------- */
    case "CMD-CPO-001":
      return { method: "POST", url: `${cmdUrl}/START_SESSION`, headers: defaultHeaders(), data: { response_url: `${cbUrl}/commands/callback/START-${Date.now()}`, token: buildValidToken({ countryCode: "IN", partyId: "CRT", uid: tokUid }), location_id: locId, evse_uid: evseUid, connector_id: connId, authorization_reference: `${prefix}-REF-1` } };
    case "CMD-CPO-002":
      return { method: "POST", url: `${cmdUrl}/STOP_SESSION`, headers: defaultHeaders(), data: { response_url: `${cbUrl}/commands/callback/STOP-${Date.now()}`, session_id: sesId } };
    case "CMD-CPO-003":
      return { method: "POST", url: `${cmdUrl}/RESERVE_NOW`, headers: defaultHeaders(), data: { response_url: `${cbUrl}/commands/callback/RES-${Date.now()}`, token: buildValidToken({ countryCode: "IN", partyId: "CRT", uid: tokUid }), expiry_date: isoNow(1800000), reservation_id: `${prefix}-RES-1`, location_id: locId, evse_uid: evseUid } };
    case "CMD-CPO-004":
      return { method: "POST", url: `${cmdUrl}/CANCEL_RESERVATION`, headers: defaultHeaders(), data: { response_url: `${cbUrl}/commands/callback/CAN-${Date.now()}`, reservation_id: `${prefix}-RES-1` } };
    case "CMD-CPO-005":
      return { method: "POST", url: `${cmdUrl}/UNLOCK_CONNECTOR`, headers: defaultHeaders(), data: { response_url: `${cbUrl}/commands/callback/UNL-${Date.now()}`, location_id: locId, evse_uid: evseUid, connector_id: connId } };
    case "CMD-CPO-006":
      return { method: "POST", url: `${cmdUrl}/START_SESSION`, headers: defaultHeaders(), data: { response_url: `${cbUrl}/commands/callback/BADLOC`, token: buildValidToken({ countryCode: "IN", partyId: "CRT", uid: tokUid }), location_id: "UNKNOWN_LOC", evse_uid: "UNKNOWN_EVSE" } };
    case "CMD-CPO-008":
      return { method: "POST", url: `${cmdUrl}/START_SESSION`, headers: defaultHeaders(), data: { response_url: `${cbUrl}/commands/callback/BADTOK`, token: buildValidToken({ countryCode: "IN", partyId: "CRT", uid: tokUid, valid: false }), location_id: locId, evse_uid: evseUid } };
    case "CMD-CPO-009":
      return { method: "POST", url: `${cmdUrl}/STOP_SESSION`, headers: defaultHeaders(), data: { response_url: `${cbUrl}/commands/callback/BADSES`, session_id: "UNKNOWN_SES" } };
    case "CMD-CPO-010":
      return { method: "POST", url: `${cmdUrl}/CANCEL_RESERVATION`, headers: defaultHeaders(), data: { response_url: `${cbUrl}/commands/callback/BADRES`, reservation_id: "UNKNOWN_RES" } };
    case "CMD-CPO-011":
      return { method: "POST", url: `${cmdUrl}/RESERVE_NOW`, headers: defaultHeaders(), data: { response_url: `${cbUrl}/commands/callback/PAST`, token: buildValidToken({ countryCode: "IN", partyId: "CRT", uid: tokUid }), expiry_date: isoNow(-3600000), reservation_id: `${prefix}-RES-PAST`, location_id: locId } };
    case "CMD-CPO-012":
      return { method: "POST", url: `${cmdUrl}/REBOOT_NOW`, headers: defaultHeaders(), data: { response_url: `${cbUrl}/commands/callback/UNK` } };
    case "CMD-CPO-013":
      return { method: "POST", url: `${cmdUrl}/START_SESSION`, headers: defaultHeaders(), data: { token: buildValidToken({ countryCode: "IN", partyId: "CRT", uid: tokUid }), location_id: locId } };

    /* -------------------- Charging Profiles -------------------- */
    case "CHP-CPO-001":
      return { method: "GET", url: `${chpUrl}/${sesId}?duration=3600&response_url=${encodeURIComponent(`${cbUrl}/chargingprofiles/callback/GET`)}`, headers: defaultHeaders() };
    case "CHP-CPO-002":
      return { method: "PUT", url: `${chpUrl}/${sesId}`, headers: defaultHeaders(), data: { charging_profile: { start_date_time: isoNow(), duration: 3600, charging_rate_unit: "W", charging_profile_period: [{ start_period: 0, limit: 7400 }] }, response_url: `${cbUrl}/chargingprofiles/callback/SET` } };
    case "CHP-CPO-003":
      return { method: "DELETE", url: `${chpUrl}/${sesId}?response_url=${encodeURIComponent(`${cbUrl}/chargingprofiles/callback/CLR`)}`, headers: defaultHeaders() };
    case "CHP-CPO-004":
      return { method: "GET", url: `${chpUrl}/UNKNOWN_SES?duration=3600&response_url=${encodeURIComponent(`${cbUrl}/chargingprofiles/callback/UNK`)}`, headers: defaultHeaders() };
    case "CHP-CPO-005":
      return { method: "PUT", url: `${chpUrl}/${sesId}`, headers: defaultHeaders(), data: { charging_profile: { charging_rate_unit: "KW" } } };

    /* -------------------- Hub Client Info -------------------- */
    case "HUB-HUB-001":
      return { method: "GET", url: hubUrl, headers: defaultHeaders() };
    case "HUB-HUB-002":
      return { method: "GET", url: `${hubUrl}?date_from=${encodeURIComponent(isoNow(-30 * 86400000))}&date_to=${encodeURIComponent(isoNow())}`, headers: defaultHeaders() };
    case "HUB-ALL-001":
      return { method: "PUT", url: `${hubUrl}/IN/CRT`, headers: defaultHeaders(), data: buildClientInfo({ countryCode: "IN", partyId: "CRT", role: "CPO", status: "CONNECTED" }) };
    case "HUB-ALL-002":
      return { method: "GET", url: `${hubUrl}/IN/CRT`, headers: defaultHeaders() };
    case "HUB-ALL-003":
      return { method: "PUT", url: `${hubUrl}/IN/CRT`, headers: defaultHeaders(), data: buildClientInfo({ countryCode: "IN", partyId: "CRT", role: "CPO", status: "ACTIVE" }) };

    default:
      return null;
  }
}

/**
 * Persist discovered version-details URL and module endpoints from real OCPI responses
 * so every subsequent request strictly follows HATEOAS discovery (never guesses URLs).
 */
async function persistDiscoveryFromResponse(projectDoc, testCase, httpResult) {
  if (!httpResult?.ok || httpResult.response?.httpStatus !== 200) return false;
  const body = httpResult.response?.body;
  if (!body || body.status_code !== 1000 || !body.data) return false;

  const targetVersion = String(projectDoc.ocpiConfig.version || "2.2.1");
  let changed = false;

  // 1. Capture exact version-details URL from GET /versions response
  if (Array.isArray(body.data) && (testCase.testCaseId === "VER-ALL-001" || testCase.module === "Transport & Security")) {
    const matched = body.data.find((v) => String(v?.version) === targetVersion && v?.url);
    if (matched?.url && projectDoc.ocpiConfig.discoveredVersionDetailsUrl !== matched.url) {
      projectDoc.ocpiConfig.discoveredVersionDetailsUrl = matched.url;
      changed = true;
    }
  }

  // 2. Capture exact module endpoints[] from version details response
  if (body.data && typeof body.data === "object" && Array.isArray(body.data.endpoints) && body.data.endpoints.length > 0) {
    const cleaned = body.data.endpoints
      .filter((e) => e?.identifier && e?.role && e?.url)
      .map((e) => ({
        identifier: String(e.identifier),
        role: String(e.role),
        url: String(e.url),
      }));
    if (cleaned.length) {
      projectDoc.ocpiConfig.discoveredEndpoints = cleaned;
      const credEp = cleaned.find((e) => e.identifier.toLowerCase() === "credentials");
      if (credEp?.url) {
        projectDoc.ocpiConfig.credentialsUrl = credEp.url;
      }
      changed = true;
    }
  }

  if (changed && typeof projectDoc.save === "function") {
    await projectDoc.save();
  }
  return changed;
}

/**
 * Automatically discover exact version-details URL and endpoints[] from the partner's
 * /versions endpoint before running tests if not already discovered.
 */
async function ensureEndpointsDiscovered(projectDoc, auth, timeoutMs = 15000) {
  if (
    projectDoc?.ocpiConfig?.discoveredVersionDetailsUrl &&
    Array.isArray(projectDoc?.ocpiConfig?.discoveredEndpoints) &&
    projectDoc.ocpiConfig.discoveredEndpoints.length > 0
  ) {
    return true;
  }

  const versionsUrl = projectDoc?.ocpiConfig?.versionsUrl;
  if (!versionsUrl) return false;
  const headers = buildOcpiHeaders({
    token: auth.activeToken,
    authScheme: auth.authScheme,
    tokenHeaderEncoding: auth.tokenHeaderEncoding,
    customHeaderName: auth.customHeaderName,
    customHeaderValue: auth.customHeaderValue,
  });

  let detailUrl = projectDoc?.ocpiConfig?.discoveredVersionDetailsUrl || "";
  if (!detailUrl) {
    const verRes = await executeHttpRequest({ method: "GET", url: versionsUrl, headers, timeoutMs });
    if (verRes.ok && verRes.response.httpStatus === 200 && Array.isArray(verRes.response.body?.data)) {
      const targetVersion = String(projectDoc.ocpiConfig.version || "2.2.1");
      const matched = verRes.response.body.data.find((v) => String(v?.version) === targetVersion && v?.url);
      if (matched?.url) {
        detailUrl = matched.url;
        projectDoc.ocpiConfig.discoveredVersionDetailsUrl = matched.url;
      }
    }
  }

  if (!detailUrl) return false;

  const detRes = await executeHttpRequest({ method: "GET", url: detailUrl, headers, timeoutMs });
  if (detRes.ok && detRes.response.httpStatus === 200 && Array.isArray(detRes.response.body?.data?.endpoints)) {
    const cleaned = detRes.response.body.data.endpoints
      .filter((e) => e?.identifier && e?.role && e?.url)
      .map((e) => ({
        identifier: String(e.identifier),
        role: String(e.role),
        url: String(e.url),
      }));
    if (cleaned.length) {
      projectDoc.ocpiConfig.discoveredEndpoints = cleaned;
      const credEp = cleaned.find((e) => e.identifier.toLowerCase() === "credentials");
      if (credEp?.url) {
        projectDoc.ocpiConfig.credentialsUrl = credEp.url;
      }
      if (typeof projectDoc.save === "function") {
        await projectDoc.save();
      }
      return true;
    }
  }
  return false;
}

async function getNextRunNumber(projectId, testCaseId) {
  const prev = await CertExecution.findOne({ projectId, testCaseId })
    .sort({ runNumber: -1 })
    .select("runNumber")
    .lean();
  return (prev?.runNumber || 0) + 1;
}

/**
 * Recompute and persist latest compliance score on project using latest execution per applicable test case.
 */
async function recomputeProjectScore(projectId) {
  const project = await CertProject.findById(projectId);
  if (!project) return null;

  const [applicable, executions, scoringCfg, levelCfg] = await Promise.all([
    getApplicableTestCasesForProject(project),
    CertExecution.find({ projectId }).sort({ executedAt: -1 }).lean(),
    getConfigValue("scoring_2_2_1", DEFAULT_SCORING_CONFIG),
    getConfigValue("certification_levels", {}),
  ]);

  const latestByCase = new Map();
  for (const ex of executions) {
    if (!latestByCase.has(ex.testCaseId)) {
      latestByCase.set(ex.testCaseId, ex);
    }
  }

  const rows = applicable.map((tc) => {
    const ex = latestByCase.get(tc.testCaseId);
    return {
      testCaseId: tc.testCaseId,
      module: tc.module,
      certificationLevel: tc.certificationLevel || "LEVEL_1",
      status: ex ? ex.status : "NOT_EXECUTED",
      severity: ex ? ex.severity : tc.severity,
      fieldComparison: ex ? resolveFieldComparisonForScoring(tc, ex) : null,
      responseHeaders: ex?.response?.headers || {},
      requestHeaders: ex?.request?.headers || {},
    };
  });

  const score = calculateComplianceScore(rows, scoringCfg, {
    levelConfig: levelCfg || {},
    endpointMatrix: project.lastEndpointMatrix || null,
  });

  project.latestScore = {
    compliancePct: score.overall.compliancePct,
    executionCoveragePct: score.overall.executionCoveragePct,
    totalApplicable: score.overall.applicable,
    executed: score.overall.executed,
    pass: score.overall.pass,
    fail: score.overall.fail,
    warning: score.overall.warning,
    blocked: score.overall.blocked,
    notApplicable: score.overall.notApplicable,
    notExecuted: score.overall.notExecuted,
    criticalIssues: score.overall.criticalIssues,
    recommendedDecision: score.recommendedDecision,
    achievedLevel: score.achievedLevel || "NONE",
    updatedAt: new Date(),
  };
  await project.save();
  return score;
}

/**
 * Execute a single test case against the configured client. Always inserts a NEW immutable CertExecution record.
 */
async function executeSingleTestCase({
  projectDoc,
  testCase,
  user,
  runId = null,
  ctx = {},
}) {
  const activeRunId = runId || generateRunId();
  const runNumber = await getNextRunNumber(projectDoc._id, testCase.testCaseId);
  const auth = getDecryptedAuthForExecution(projectDoc);
  const settings = (await getConfigValue("platform_settings", {})) || {};
  const timeoutMs = Number(settings.defaultTimeoutMs) || 15000;

  // Ensure exact OCPI URLs are discovered from /versions -> version_details before running tests
  if (testCase.testCaseId !== "VER-ALL-001" && testCase.testCaseId !== "VER-ALL-005") {
    await ensureEndpointsDiscovered(projectDoc, auth, timeoutMs).catch(() => {});
  }

  // Manual or E2E flow without automated single-request spec
  const spec =
    testCase.executionType === "MANUAL" || testCase.itemType === "E2E"
      ? null
      : buildRequestSpec(testCase, projectDoc, auth, ctx);

  if (!spec) {
    const exec = await CertExecution.create({
      executionId: generateExecutionId(),
      runId: activeRunId,
      runNumber,
      projectId: projectDoc._id,
      assessmentId: projectDoc.assessmentId,
      testCaseId: testCase.testCaseId,
      testCaseSnapshot: buildSnapshot(testCase),
      module: testCase.module,
      role: projectDoc.ocpiConfig.role,
      executionMode: testCase.executionType === "MANUAL" ? "MANUAL" : "SEMI_AUTOMATED",
      expectedSummary: testCase.expectedResult || "",
      actualSummary:
        testCase.executionType === "MANUAL"
          ? "Awaiting manual verification and engineer remarks."
          : "Awaiting interactive trigger / callback verification.",
      status: "NOT_EXECUTED",
      severity: testCase.severity || "HIGH",
      isBreaking: false,
      findings: {
        expected: testCase.expectedResult || "",
        actual: "Not yet verified manually.",
        recommendation: `Perform steps for ${testCase.testCaseId} and record Pass/Fail/N/A with evidence.`,
      },
      executedBy: user?.id || "SYSTEM",
      executedByName: user?.displayName || user?.username || "System",
      executedAt: new Date(),
    });
    return exec.toObject();
  }

  // Guard destructive writes on PRODUCTION unless explicitly enabled
  const isWrite = ["POST", "PUT", "PATCH", "DELETE"].includes(spec.method);
  if (
    projectDoc.ocpiConfig.environment === "PRODUCTION" &&
    isWrite &&
    !projectDoc.ocpiConfig.allowDestructiveWrites &&
    testCase.module !== "Tokens"
  ) {
    const exec = await CertExecution.create({
      executionId: generateExecutionId(),
      runId: activeRunId,
      runNumber,
      projectId: projectDoc._id,
      assessmentId: projectDoc.assessmentId,
      testCaseId: testCase.testCaseId,
      testCaseSnapshot: buildSnapshot(testCase),
      module: testCase.module,
      role: projectDoc.ocpiConfig.role,
      executionMode: testCase.executionType,
      request: { method: spec.method, url: spec.url, headers: {}, body: spec.data || null },
      expectedSummary: testCase.expectedResult || "",
      actualSummary: "BLOCKED by production write-safety guard.",
      status: "BLOCKED",
      severity: testCase.severity || "HIGH",
      isBreaking: false,
      findings: {
        expected: testCase.expectedResult || "",
        actual: "Blocked before sending write request to PRODUCTION.",
        whyFailed: "Project environment is PRODUCTION and allowDestructiveWrites is disabled.",
        recommendation: "Run write tests on UAT, or explicitly enable 'Allow Write Tests' in project OCPI config.",
      },
      executedBy: user?.id || "SYSTEM",
      executedByName: user?.displayName || user?.username || "System",
      executedAt: new Date(),
    });
    return exec.toObject();
  }

  const httpResult = await executeHttpRequest({
    method: spec.method,
    url: spec.url,
    headers: spec.headers,
    data: spec.data,
    rawBody: spec.rawBody,
    timeoutMs,
  });

  // Save discovered version-details URL & module endpoints[] whenever returned live
  await persistDiscoveryFromResponse(projectDoc, testCase, httpResult).catch(() => {});

  const extraChecks =
    httpResult.ok && typeof spec.postCheck === "function"
      ? spec.postCheck(httpResult)
      : [...(spec.extraChecks || [])];

  const evalResult = evaluateTestResult(testCase, httpResult, extraChecks);

  // Carry forward previously waived FAIL/WARN checks on the same rule name across reruns
  const prevExec = await CertExecution.findOne({ projectId: projectDoc._id, testCaseId: testCase.testCaseId })
    .sort({ executedAt: -1 })
    .select("validationResults")
    .lean();
  const prevWaivers = new Map();
  for (const pv of prevExec?.validationResults || []) {
    if ((pv.status === "FAIL" || pv.status === "WARN") && pv.ignored && pv.rule) {
      prevWaivers.set(pv.rule, {
        ignoredBy: pv.ignoredBy || "",
        ignoredAt: pv.ignoredAt || null,
        ignoredReason: pv.ignoredReason || "",
      });
    }
  }

  let finalStatus = evalResult.status;
  let finalBreaking = Boolean(evalResult.isBreaking);
  let finalSummary = evalResult.actualSummary;
  let finalWhyFailed = evalResult.findings?.whyFailed || "";
  const finalValidation = (evalResult.validationResults || []).map((v) => {
    const waiver = prevWaivers.get(v.rule);
    if (waiver && (v.status === "FAIL" || v.status === "WARN")) {
      return { ...v, ignored: true, ...waiver };
    }
    return v;
  });

  if (prevWaivers.size > 0) {
    const activeFails = finalValidation.filter((v) => v.status === "FAIL" && !v.ignored);
    const activeWarns = finalValidation.filter((v) => v.status === "WARN" && !v.ignored);
    const reappliedCount = finalValidation.filter((v) => (v.status === "FAIL" || v.status === "WARN") && v.ignored).length;
    if (reappliedCount > 0) {
      finalStatus = activeFails.length > 0 ? "FAIL" : activeWarns.length > 0 ? "WARNING" : "PASS";
      finalBreaking = activeFails.length > 0 ? finalBreaking : false;
      finalSummary =
        finalStatus === "PASS"
          ? `PASS (${reappliedCount} waived check(s) preserved & documented in report)`
          : `${finalStatus} (${activeFails.length} active fail, ${activeWarns.length} active warn, ${reappliedCount} waived)`;
      finalWhyFailed =
        activeFails.length > 0
          ? activeFails.map((v) => `[${v.rule}] ${v.message}`).join(" | ")
          : activeWarns.map((v) => `[${v.rule}] ${v.message}`).join(" | ");
    }
  }

  const exec = await CertExecution.create({
    executionId: generateExecutionId(),
    runId: activeRunId,
    runNumber,
    projectId: projectDoc._id,
    assessmentId: projectDoc.assessmentId,
    testCaseId: testCase.testCaseId,
    testCaseSnapshot: buildSnapshot(testCase),
    module: testCase.module,
    role: projectDoc.ocpiConfig.role,
    executionMode: testCase.executionType,
    request: httpResult.request,
    response: {
      httpStatus: httpResult.response.httpStatus,
      ocpiStatus: httpResult.response.ocpiStatus,
      ocpiStatusMessage: httpResult.response.ocpiStatusMessage,
      headers: httpResult.response.headers,
      body: httpResult.response.body,
    },
    expectedSummary: testCase.expectedResult || `HTTP ${testCase.expectedHttp} / OCPI ${testCase.expectedOcpi}`,
    actualSummary: finalSummary,
    validationResults: finalValidation,
    status: finalStatus,
    severity: testCase.severity || "HIGH",
    isBreaking: finalBreaking,
    durationMs: httpResult.durationMs,
    findings: {
      ...(evalResult.findings || {}),
      whyFailed: finalWhyFailed,
    },
    executedBy: user?.id || "SYSTEM",
    executedByName: user?.displayName || user?.username || "System",
    executedAt: new Date(),
  });

  return exec.toObject();
}

/**
 * Execute a batch of applicable test cases (all, module, or selected testCaseIds).
 */
async function executeBatch({ projectDoc, moduleName = null, testCaseIds = null, user, ctx = {} }) {
  const runId = generateRunId();
  let cases = await getApplicableTestCasesForProject(projectDoc);
  if (moduleName) {
    cases = cases.filter((c) => c.module === moduleName);
  }
  if (Array.isArray(testCaseIds) && testCaseIds.length) {
    const set = new Set(testCaseIds.map((id) => String(id).toUpperCase()));
    cases = cases.filter((c) => set.has(c.testCaseId));
  }

  const results = [];
  for (const tc of cases) {
    if (tc.executionType === "MANUAL" && !testCaseIds) {
      // Do not spam NOT_EXECUTED rows during bulk auto-run unless explicitly requested
      continue;
    }
    const res = await executeSingleTestCase({ projectDoc, testCase: tc, user, runId, ctx });
    results.push(res);
  }

  if (projectDoc.status === "DRAFT" || projectDoc.status === "CONNECTIVITY_CHECK") {
    projectDoc.status = "IN_PROGRESS";
    await projectDoc.save();
  }

  const score = await recomputeProjectScore(projectDoc._id);
  return { runId, executedCount: results.length, results, score };
}

/**
 * Record a manual / semi-automated engineer decision as a new immutable execution record.
 */
async function recordManualResult({
  projectDoc,
  testCaseId,
  status,
  actualSummary,
  remarks,
  evidence = [],
  user,
}) {
  const tc = await CertTestCase.findOne({
    testCaseId: String(testCaseId).toUpperCase(),
    ocpiVersion: projectDoc.ocpiConfig.version || "2.2.1",
  }).lean();
  if (!tc) throw new Error(`Test case "${testCaseId}" not found in catalogue.`);

  const prevExec = await CertExecution.findOne({ projectId: projectDoc._id, testCaseId: tc.testCaseId })
    .sort({ executedAt: -1 })
    .lean();
  const runNumber = (prevExec?.runNumber || 0) + 1;
  const cleanStatus = ["PASS", "FAIL", "WARNING", "BLOCKED", "NOT_APPLICABLE", "NOT_EXECUTED"].includes(status)
    ? status
    : "NOT_EXECUTED";
  const isBreaking = cleanStatus === "FAIL" && (tc.isBreakingIfFailed || tc.priority === "P0");

  // Preserve previous automated request/response/validation evidence on manual override
  // (still creates a NEW immutable CertExecution document so history is never overwritten)
  const carriedValidation = Array.isArray(prevExec?.validationResults)
    ? [...prevExec.validationResults]
    : [];
  carriedValidation.push({
    rule: "Manual Verification / Override",
    status: cleanStatus === "FAIL" ? "FAIL" : cleanStatus === "WARNING" ? "WARN" : cleanStatus === "PASS" ? "PASS" : "INFO",
    expected: cleanStatus,
    actual: actualSummary || cleanStatus,
    message: `Marked ${cleanStatus} by ${user?.displayName || user?.username || "Engineer"}${remarks ? ` — ${remarks}` : ""}`,
  });

  const exec = await CertExecution.create({
    executionId: generateExecutionId(),
    runId: generateRunId(),
    runNumber,
    projectId: projectDoc._id,
    assessmentId: projectDoc.assessmentId,
    testCaseId: tc.testCaseId,
    testCaseSnapshot: buildSnapshot(tc),
    module: tc.module,
    role: projectDoc.ocpiConfig.role,
    executionMode: tc.executionType === "AUTOMATED" ? "SEMI_AUTOMATED" : tc.executionType,
    request: prevExec?.request || { method: "", url: "", headers: {}, body: null },
    response: prevExec?.response || { httpStatus: null, ocpiStatus: null, ocpiStatusMessage: null, headers: {}, body: null },
    durationMs: prevExec?.durationMs ?? null,
    validationResults: carriedValidation,
    expectedSummary: tc.expectedResult || "",
    actualSummary: actualSummary || `Manually marked as ${cleanStatus}`,
    status: cleanStatus,
    severity: tc.severity || "HIGH",
    isBreaking,
    findings: {
      expected: tc.expectedResult || "",
      actual: actualSummary || cleanStatus,
      whyFailed: cleanStatus === "FAIL" ? (remarks || "Manually flagged as failed by certification engineer.") : "",
      rootCause: cleanStatus === "FAIL" ? (tc.rcaTemplate?.possibleCauses?.join(" ") || "") : "",
      violatedSpec: cleanStatus === "FAIL" ? (tc.specReference || "") : "",
      impact: cleanStatus === "FAIL" ? (tc.rcaTemplate?.impact || "") : "",
      recommendation: cleanStatus === "FAIL" || cleanStatus === "WARNING" ? (tc.rcaTemplate?.recommendation || "") : "",
      retestSteps: cleanStatus === "FAIL" ? (tc.rcaTemplate?.retestSteps || "") : "",
      breakingIssues: isBreaking ? [actualSummary || remarks || `${tc.testCaseId} failed`] : [],
      advice: cleanStatus === "WARNING" && remarks ? [remarks] : [],
    },
    evidence: (Array.isArray(evidence) ? evidence : []).map((ev) => ({
      label: String(ev.label || "Evidence"),
      content: String(ev.content || ""),
      addedBy: user?.username || "engineer",
      addedAt: new Date(),
    })),
    remarks: String(remarks || ""),
    executedBy: user?.id || "SYSTEM",
    executedByName: user?.displayName || user?.username || "Engineer",
    executedAt: new Date(),
  });

  if (projectDoc.status === "DRAFT" || projectDoc.status === "CONNECTIVITY_CHECK") {
    projectDoc.status = "IN_PROGRESS";
    await projectDoc.save();
  }

  const score = await recomputeProjectScore(projectDoc._id);
  return { execution: exec.toObject(), score };
}

/**
 * Returns the latest status matrix for all applicable test cases in a project.
 */
async function getProjectTestMatrix(projectDoc) {
  const [applicable, executions, scoringCfg, levelCfg] = await Promise.all([
    getApplicableTestCasesForProject(projectDoc),
    CertExecution.find({ projectId: projectDoc._id }).sort({ executedAt: -1 }).lean(),
    getConfigValue("scoring_2_2_1", DEFAULT_SCORING_CONFIG),
    getConfigValue("certification_levels", {}),
  ]);

  const latestMap = new Map();
  const countMap = new Map();
  for (const ex of executions) {
    countMap.set(ex.testCaseId, (countMap.get(ex.testCaseId) || 0) + 1);
    if (!latestMap.has(ex.testCaseId)) latestMap.set(ex.testCaseId, ex);
  }

  const matrix = applicable.map((tc) => {
    const latest = latestMap.get(tc.testCaseId) || null;
    return {
      testCase: tc,
      latestExecution: latest,
      attemptCount: countMap.get(tc.testCaseId) || 0,
      status: latest ? latest.status : "NOT_EXECUTED",
      severity: latest ? latest.severity : tc.severity,
      endpointImpact: computeTestCaseEndpointImpact(tc, projectDoc.lastEndpointMatrix),
    };
  });

  const score = calculateComplianceScore(
    matrix.map((m) => ({
      testCaseId: m.testCase.testCaseId,
      module: m.testCase.module,
      certificationLevel: m.testCase.certificationLevel || "LEVEL_1",
      status: m.status,
      severity: m.severity,
      fieldComparison: m.latestExecution
        ? resolveFieldComparisonForScoring(m.testCase, m.latestExecution)
        : null,
      responseHeaders: m.latestExecution?.response?.headers || {},
      requestHeaders: m.latestExecution?.request?.headers || {},
    })),
    scoringCfg,
    {
      levelConfig: levelCfg || {},
      endpointMatrix: projectDoc.lastEndpointMatrix || null,
    }
  );

  return { matrix, score };
}

/**
 * Toggle consideration (accept/ignore or restore) for a single FAIL or WARN rule on an execution.
 * Creates a NEW immutable execution record preserving all original request/response evidence.
 * Test case becomes PASS only when 0 active (un-ignored) FAIL rules and 0 active WARN rules remain.
 */
async function toggleWarningIgnored({
  projectDoc,
  executionId,
  rule,
  ignored = true,
  reason = "",
  user,
}) {
  const prev = await CertExecution.findOne({ projectId: projectDoc._id, executionId }).lean();
  if (!prev) throw new Error("Execution record not found.");

  const results = (prev.validationResults || []).map((v) => ({ ...v }));
  const target = results.find(
    (v) => v.rule === rule && (v.status === "WARN" || v.status === "FAIL")
  );
  if (!target) throw new Error(`FAIL/WARN rule "${rule}" not found on ${executionId}.`);

  target.ignored = Boolean(ignored);
  target.ignoredBy = ignored ? (user?.displayName || user?.username || "Engineer") : "";
  target.ignoredAt = ignored ? new Date() : null;
  target.ignoredReason = ignored ? String(reason || "").trim().slice(0, 500) : "";

  const activeFails = results.filter((v) => v.status === "FAIL" && !v.ignored);
  const activeWarns = results.filter((v) => v.status === "WARN" && !v.ignored);
  const ignoredCount = results.filter((v) => (v.status === "FAIL" || v.status === "WARN") && v.ignored).length;

  const nextStatus = activeFails.length > 0 ? "FAIL" : activeWarns.length > 0 ? "WARNING" : "PASS";
  const runNumber = await getNextRunNumber(projectDoc._id, prev.testCaseId);

  const baseSummary = String(prev.actualSummary || "")
    .replace(/\s*\|\s*(PASS|WARNING|FAIL)\s*\(.*accepted.*\)$/i, "")
    .replace(/^(PASS|WARNING|FAIL)\s*\([^)]*accepted[^)]*\)\s*/i, "")
    .trim();
  const statusNote =
    nextStatus === "PASS" && ignoredCount > 0
      ? `PASS (${ignoredCount} check(s) accepted/ignored & documented in report)`
      : ignoredCount > 0
      ? `${nextStatus} (${activeFails.length} active fail, ${activeWarns.length} active warn, ${ignoredCount} accepted)`
      : baseSummary || nextStatus;

  const newExec = await CertExecution.create({
    executionId: generateExecutionId(),
    runId: prev.runId || generateRunId(),
    runNumber,
    projectId: projectDoc._id,
    assessmentId: projectDoc.assessmentId,
    testCaseId: prev.testCaseId,
    testCaseSnapshot: prev.testCaseSnapshot,
    module: prev.module,
    role: prev.role,
    executionMode: prev.executionMode,
    request: prev.request,
    response: prev.response,
    expectedSummary: prev.expectedSummary,
    actualSummary: statusNote,
    validationResults: results,
    status: nextStatus,
    severity: prev.severity,
    isBreaking: activeFails.length > 0 ? prev.isBreaking : false,
    durationMs: prev.durationMs,
    findings: {
      ...(prev.findings || {}),
      whyFailed:
        activeFails.length > 0
          ? activeFails.map((v) => `[${v.rule}] ${v.message}`).join(" | ")
          : activeWarns.map((v) => `[${v.rule}] ${v.message}`).join(" | "),
    },
    evidence: prev.evidence || [],
    remarks: prev.remarks || "",
    executedBy: user?.id || "SYSTEM",
    executedByName: user?.displayName || user?.username || "Engineer",
    executedAt: new Date(),
  });

  const score = await recomputeProjectScore(projectDoc._id);
  return { execution: newExec.toObject(), score };
}

/**
 * Clear all execution history and waived flags for a single test case within a project,
 * resetting it back to NOT_EXECUTED so it can be retested completely fresh.
 */
async function clearTestCaseExecutions({ projectDoc, testCaseId }) {
  const tcId = String(testCaseId || "").trim().toUpperCase();
  if (!tcId) throw new Error("testCaseId is required.");

  const del = await CertExecution.deleteMany({
    projectId: projectDoc._id,
    testCaseId: tcId,
  });

  const score = await recomputeProjectScore(projectDoc._id);
  return {
    testCaseId: tcId,
    deletedCount: del.deletedCount || 0,
    score,
  };
}

module.exports = {
  generateExecutionId,
  generateRunId,
  recomputeProjectScore,
  executeSingleTestCase,
  executeBatch,
  recordManualResult,
  toggleWarningIgnored,
  clearTestCaseExecutions,
  getProjectTestMatrix,
};
