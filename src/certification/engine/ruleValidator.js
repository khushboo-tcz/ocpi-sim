const { validatePayloadAgainstSchema, resolveSchemaRef } = require("./schemaValidator");

const RFC3339_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;
const ISO3_RE = /^[A-Z]{3}$/;
const ISO2_RE = /^[A-Z]{2}$/;
const HHMM_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const VALID_DAYS = new Set([
  "MONDAY", "TUESDAY", "WEDNESDAY", "THURSDAY", "FRIDAY", "SATURDAY", "SUNDAY",
]);
const VALID_PRICE_TYPES = new Set(["ENERGY", "FLAT", "PARKING_TIME", "TIME"]);

/**
 * Parse expected codes from Excel text like "200 / 201" or "401 / 400" or "N/A (or 2001)".
 */
function parseAllowedCodes(spec) {
  if (!spec) return [];
  const matches = String(spec).match(/\b\d{3,4}\b/g);
  return matches ? matches.map(Number) : [];
}

function getHeaderCI(headers = {}, name) {
  const target = String(name).toLowerCase();
  for (const [k, v] of Object.entries(headers || {})) {
    if (k.toLowerCase() === target) return v;
  }
  return undefined;
}

/**
 * Deep OCPI 2.2.1 Tariff business-rule validator (beyond simple Ajv schema).
 */
function validateTariffBusinessRules(data) {
  const checks = [];
  const list = Array.isArray(data) ? data : data ? [data] : [];
  if (!list.length) {
    return [{ rule: "Tariff Data Presence", status: "INFO", message: "No tariff objects returned to inspect business rules." }];
  }

  for (const t of list.slice(0, 10)) {
    const id = t?.id || "unknown";
    if (!ISO3_RE.test(String(t?.currency || ""))) {
      checks.push({ rule: `Tariff ${id}: ISO 4217 currency`, status: "FAIL", path: `$.currency`, expected: "3-letter ISO 4217", actual: t?.currency, message: `Invalid currency code "${t?.currency}".` });
    }
    if (!Array.isArray(t?.elements) || t.elements.length === 0) {
      checks.push({ rule: `Tariff ${id}: elements non-empty`, status: "FAIL", path: "$.elements", expected: ">= 1 TariffElement", actual: t?.elements?.length || 0, message: "OCPI 2.2.1 requires at least 1 TariffElement." });
      continue;
    }

    t.elements.forEach((el, ei) => {
      if (!Array.isArray(el?.price_components) || el.price_components.length === 0) {
        checks.push({ rule: `Tariff ${id}.elements[${ei}]: price_components`, status: "FAIL", path: `$.elements[${ei}].price_components`, expected: ">= 1 PriceComponent", actual: 0, message: "Each TariffElement must define at least 1 PriceComponent." });
      } else {
        el.price_components.forEach((pc, pi) => {
          if (!VALID_PRICE_TYPES.has(pc?.type)) {
            checks.push({ rule: `Tariff ${id}: price_component type`, status: "FAIL", path: `$.elements[${ei}].price_components[${pi}].type`, expected: [...VALID_PRICE_TYPES].join("|"), actual: pc?.type, message: `Invalid PriceComponent type "${pc?.type}".` });
          }
          if (typeof pc?.step_size !== "number" || pc.step_size < 1) {
            checks.push({ rule: `Tariff ${id}: step_size >= 1`, status: "FAIL", path: `$.elements[${ei}].price_components[${pi}].step_size`, expected: ">= 1", actual: pc?.step_size, message: `step_size must be an integer >= 1.` });
          }
          if (typeof pc?.price !== "number") {
            checks.push({ rule: `Tariff ${id}: price numeric`, status: "FAIL", path: `$.elements[${ei}].price_components[${pi}].price`, expected: "number", actual: typeof pc?.price, message: `Price must be numeric.` });
          }
        });
      }

      const r = el?.restrictions;
      if (r && typeof r === "object") {
        if (r.start_time && !HHMM_RE.test(r.start_time)) {
          checks.push({ rule: `Tariff ${id}: restriction start_time`, status: "FAIL", path: `$.elements[${ei}].restrictions.start_time`, expected: "HH:MM", actual: r.start_time, message: `Invalid start_time format.` });
        }
        if (r.end_time && !HHMM_RE.test(r.end_time)) {
          checks.push({ rule: `Tariff ${id}: restriction end_time`, status: "FAIL", path: `$.elements[${ei}].restrictions.end_time`, expected: "HH:MM", actual: r.end_time, message: `Invalid end_time format.` });
        }
        if (r.start_date && !DATE_RE.test(r.start_date)) {
          checks.push({ rule: `Tariff ${id}: restriction start_date`, status: "FAIL", path: `$.elements[${ei}].restrictions.start_date`, expected: "YYYY-MM-DD", actual: r.start_date, message: `Invalid start_date format.` });
        }
        if (r.end_date && !DATE_RE.test(r.end_date)) {
          checks.push({ rule: `Tariff ${id}: restriction end_date`, status: "FAIL", path: `$.elements[${ei}].restrictions.end_date`, expected: "YYYY-MM-DD", actual: r.end_date, message: `Invalid end_date format.` });
        }
        if (Array.isArray(r.day_of_week)) {
          const badDays = r.day_of_week.filter((d) => !VALID_DAYS.has(d));
          if (badDays.length) {
            checks.push({ rule: `Tariff ${id}: day_of_week enum`, status: "FAIL", path: `$.elements[${ei}].restrictions.day_of_week`, expected: "Valid weekday enums", actual: badDays.join(","), message: `Invalid day_of_week value(s): ${badDays.join(", ")}.` });
          }
        }
      }
    });
  }

  if (!checks.length) {
    checks.push({ rule: "Tariff Business Rules", status: "PASS", message: `All ${list.length} inspected Tariff object(s) passed OCPI 2.2.1 structural & restriction checks.` });
  }
  return checks;
}

/**
 * Deep OCPI 2.2.1 Location business-rule checks.
 */
function validateLocationBusinessRules(data) {
  const checks = [];
  const list = Array.isArray(data) ? data : data ? [data] : [];
  if (!list.length) return [];

  for (const loc of list.slice(0, 10)) {
    const id = loc?.id || "unknown";
    if (loc?.country && !ISO3_RE.test(String(loc.country))) {
      checks.push({ rule: `Location ${id}: ISO-3166 alpha-3 country`, status: "FAIL", path: "$.country", expected: "3-char ISO-3166 alpha-3 (e.g. IND, NLD)", actual: loc.country, message: `Location.country must be ISO-3166 alpha-3, received "${loc.country}".` });
    }
    if (loc?.country_code && !ISO2_RE.test(String(loc.country_code))) {
      checks.push({ rule: `Location ${id}: ISO-3166 alpha-2 country_code`, status: "FAIL", path: "$.country_code", expected: "2-char ISO-3166 alpha-2", actual: loc.country_code, message: `Location.country_code must be 2 letters.` });
    }
    if (loc?.publish === false && !loc?.publish_allowed_to) {
      checks.push({ rule: `Location ${id}: private publish_allowed_to`, status: "WARN", path: "$.publish_allowed_to", expected: "PublishTokenType[] when restricted", actual: "omitted", message: "Private location (publish=false) has no publish_allowed_to tokens specified." });
    }
  }
  if (!checks.length) {
    checks.push({ rule: "Location Business Rules", status: "PASS", message: `All ${list.length} inspected Location object(s) passed country/coordinate checks.` });
  }
  return checks;
}

/**
 * Evaluate an executed HTTP exchange against a test case definition.
 * Returns { status, validationResults, findings }.
 */
function evaluateTestResult(testCase, httpResult, extraChecks = []) {
  const validationResults = [];
  const missingFields = [];
  const invalidFields = [];
  const breakingIssues = [];
  const advice = [];

  if (!httpResult.ok) {
    validationResults.push({
      rule: "Endpoint Reachability",
      status: "FAIL",
      expected: "Reachable HTTP/HTTPS endpoint",
      actual: httpResult.networkError,
      message: httpResult.errorMessage || "Unable to connect to endpoint.",
    });
    return buildFailureEnvelope({
      testCase,
      status: testCase.priority === "P0" ? "FAIL" : "BLOCKED",
      validationResults,
      missingFields,
      invalidFields,
      breakingIssues: [`Endpoint unreachable: ${httpResult.errorMessage || httpResult.networkError}`],
      advice: [
        "Verify the client Base URL, DNS resolution, TLS certificate, and firewall/IP allowlist rules.",
        "Confirm the endpoint responds within the configured timeout window.",
      ],
      actualSummary: `Network error: ${httpResult.networkError}`,
      whyFailed: `HTTP request failed before receiving a response (${httpResult.errorMessage}).`,
    });
  }

  const { httpStatus, ocpiStatus, ocpiStatusMessage, rawHeaders, body } = httpResult.response;
  const allowedHttp = parseAllowedCodes(testCase.expectedHttp);
  const allowedOcpi = parseAllowedCodes(testCase.expectedOcpi);
  const allowsNaOcpi = /N\/A/i.test(String(testCase.expectedOcpi || ""));

  // 1. HTTP Status Code assertion
  if (allowedHttp.length > 0) {
    const httpMatch = allowedHttp.includes(httpStatus);
    validationResults.push({
      rule: "HTTP Status Code",
      status: httpMatch ? "PASS" : "FAIL",
      expected: allowedHttp.join(" / "),
      actual: httpStatus,
      message: httpMatch
        ? `HTTP ${httpStatus} matches expected status (${allowedHttp.join(" / ")}).`
        : `Expected HTTP ${allowedHttp.join(" / ")}, received HTTP ${httpStatus}.`,
    });
    if (!httpMatch && httpStatus >= 500) {
      breakingIssues.push(`Server returned unhandled HTTP ${httpStatus} instead of graceful OCPI error response.`);
    }
  }

  // 2. Never blindly trust HTTP 200 — check OCPI Envelope & Status Code
  const isJsonObject = body && typeof body === "object" && !Array.isArray(body);
  const expectEnvelope =
    httpStatus === 200 ||
    httpStatus === 201 ||
    (allowedOcpi.length > 0 && !allowsNaOcpi);

  if (expectEnvelope && httpStatus !== 404 && httpStatus !== 405 && httpStatus !== 401) {
    if (!isJsonObject) {
      validationResults.push({
        rule: "OCPI JSON Envelope",
        status: "FAIL",
        expected: "JSON object with status_code, timestamp, data",
        actual: typeof body,
        message: "Response body is not a valid OCPI JSON object.",
      });
      breakingIssues.push("Response is missing the mandatory OCPI JSON envelope.");
    } else {
      const hasStatusCode = typeof body.status_code === "number";
      const hasTimestamp = typeof body.timestamp === "string" && RFC3339_RE.test(body.timestamp);
      if (!hasStatusCode) missingFields.push("$.status_code");
      if (!body.timestamp) missingFields.push("$.timestamp");
      else if (!hasTimestamp) invalidFields.push(`$.timestamp ("${body.timestamp}" is not RFC 3339)`);

      validationResults.push({
        rule: "OCPI Response Envelope",
        status: hasStatusCode && hasTimestamp ? "PASS" : "FAIL",
        expected: "status_code (int) + timestamp (RFC 3339 UTC)",
        actual: `status_code=${body.status_code}, timestamp=${body.timestamp || "missing"}`,
        message:
          hasStatusCode && hasTimestamp
            ? "Valid OCPI response envelope."
            : "OCPI response envelope is missing status_code or valid RFC 3339 timestamp.",
      });
    }
  }

  // 3. OCPI Status Code check
  if (allowedOcpi.length > 0 && !(allowsNaOcpi && ocpiStatus === null)) {
    const ocpiMatch = ocpiStatus !== null && allowedOcpi.includes(ocpiStatus);
    validationResults.push({
      rule: "OCPI Status Code",
      status: ocpiMatch ? "PASS" : allowsNaOcpi ? "WARN" : "FAIL",
      expected: testCase.expectedOcpi,
      actual: ocpiStatus === null ? "missing" : ocpiStatus,
      message: ocpiMatch
        ? `OCPI status_code ${ocpiStatus} matches expected (${allowedOcpi.join(" / ")}).`
        : `Expected OCPI status_code ${testCase.expectedOcpi}, received ${ocpiStatus === null ? "none" : ocpiStatus}${ocpiStatusMessage ? ` (${ocpiStatusMessage})` : ""}.`,
    });
  }

  // 4. Schema Validation (Ajv against official OCPI 2.2.1 schemas) for 2xx happy/schema tests
  let fieldComparison = null;
  if (
    isJsonObject &&
    (httpStatus === 200 || httpStatus === 201) &&
    ocpiStatus === 1000 &&
    testCase.category !== "Negative"
  ) {
    const schemaRef = resolveSchemaRef(testCase);
    if (schemaRef) {
      const schemaRes = validatePayloadAgainstSchema(schemaRef, body);
      if (!schemaRes.skipped) {
        fieldComparison = schemaRes.fieldComparison || null;
        const fc = fieldComparison || { mandatoryPresent: [], mandatoryMissing: [], mandatoryTotal: 0, extraFields: [] };
        const coreOk = schemaRes.coreOk !== false;

        // 4a. Mandatory & Standard OCPI 2.2.1 Fields (required, types, enums, formats)
        validationResults.push({
          rule: `JSON Schema — Mandatory & Standard Fields (${schemaRef})`,
          status: coreOk ? "PASS" : "FAIL",
          expected: `All mandatory OCPI 2.2.1 fields valid (${fc.mandatoryTotal} required)`,
          actual: coreOk
            ? `${fc.mandatoryPresent.length}/${fc.mandatoryTotal} mandatory field(s) present & valid`
            : `${schemaRes.coreErrors.length} standard/mandatory violation(s)`,
          message: coreOk
            ? `All mandatory OCPI 2.2.1 fields are present and valid (${fc.mandatoryPresent.length}/${fc.mandatoryTotal}).${fc.extraFields.length ? ` (${fc.extraFields.length} extra non-standard field(s) listed separately below.)` : ""}`
            : schemaRes.coreErrors.slice(0, 8).map((e) => `${e.path}: ${e.message}`).join("; "),
        });

        // 4b. Extra / Non-Standard Fields (separated cleanly as WARN — not hard-failing mandatory compliance!)
        if (schemaRes.extraFields.length > 0) {
          const extraList = schemaRes.extraFields.join(", ");
          const msg = `${schemaRes.extraFields.length} extra field(s) returned that are NOT required or defined by pure OCPI 2.2.1: ${extraList}. Remove them for strict OCPI schema parity, or waive if intentionally kept for custom extensions.`;
          validationResults.push({
            rule: `Extra / Non-Standard Fields (${schemaRes.extraFields.length})`,
            status: "WARN",
            path: "$",
            expected: "Only standard OCPI 2.2.1 fields (no extra properties)",
            actual: extraList,
            message: msg,
          });
          advice.push(msg);
        }

        missingFields.push(...schemaRes.missingFields);
        invalidFields.push(...schemaRes.invalidFields);
        if (!coreOk) {
          breakingIssues.push(`Mandatory/standard schema failure against ${schemaRef} (${schemaRes.coreErrors.length} violation(s)).`);
        }
      }
    }

    // 5. Module-specific deep business-rule validation
    const mod = String(testCase.module || "").toLowerCase();
    if (mod === "tariffs") {
      validationResults.push(...validateTariffBusinessRules(body.data));
    } else if (mod === "locations") {
      validationResults.push(...validateLocationBusinessRules(body.data));
    }

    // 5b. Highlight deprecated OCPI version "2.2" (allowed, NOT hard-failed)
    const versionEntries = Array.isArray(body.data) ? body.data : [];
    const advertisedVersions = versionEntries.length
      ? versionEntries.map((v) => v?.version).filter(Boolean)
      : body.data?.version
      ? [body.data.version]
      : [];
    if (mod === "versions" && advertisedVersions.includes("2.2")) {
      const msg =
        'OCPI version "2.2" is DEPRECATED (allowed for backward compatibility, do not use — use "2.2.1" instead).';
      validationResults.push({
        rule: "Deprecated OCPI Version (2.2)",
        status: "WARN",
        path: "$.data[].version",
        expected: 'Remove deprecated "2.2" and use "2.2.1"',
        actual: advertisedVersions.join(", "),
        message: msg,
      });
      advice.push(msg);
    }

    // 5c. Warn when an advertised version string does not match the version inside its own URL
    if (mod === "versions" && versionEntries.length > 0) {
      for (const [idx, entry] of versionEntries.entries()) {
        const ver = entry?.version ? String(entry.version).trim() : "";
        const urlStr = entry?.url ? String(entry.url).trim() : "";
        if (!ver || !urlStr) continue;
        // Check if URL contains a version-like segment (e.g. /2.2/, /2.2.1/, /2.1.1/) that mismatches `ver`
        const segMatches = urlStr.match(/\/(\d+\.\d+(?:\.\d+)?)(?:\/|$|\?)/g);
        if (segMatches && !segMatches.some((seg) => seg.includes(`/${ver}/`) || seg.endsWith(`/${ver}`))) {
          const msg = `Version and URL do not match at data[${idx}]: advertised version "${ver}" does not match URL "${urlStr}".`;
          validationResults.push({
            rule: `Version / URL Mismatch (data[${idx}])`,
            status: "WARN",
            path: `$.data[${idx}].url`,
            expected: `URL containing /${ver}/`,
            actual: urlStr,
            message: msg,
          });
          advice.push(msg);
        }
      }
    }
  }

  // 6. Tracing header hygiene advice on functional endpoints
  const isFunctional =
    !["versions", "credentials", "hub client info"].includes(String(testCase.module || "").toLowerCase());
  if (isFunctional && httpStatus >= 200 && httpStatus < 300) {
    const echoedReqId = getHeaderCI(rawHeaders, "x-request-id");
    const echoedCorrId = getHeaderCI(rawHeaders, "x-correlation-id");
    if (!echoedReqId || !echoedCorrId) {
      advice.push(
        "Echo X-Request-ID and X-Correlation-ID headers on functional module responses to simplify roaming incident debugging."
      );
    }
  }

  // 7. Append any handler-specific checks (pagination, Location header, read-back match, Token A invalidation, etc.)
  for (const c of extraChecks) {
    validationResults.push(c);
    if (c.status === "FAIL" && testCase.priority === "P0") {
      breakingIssues.push(c.message);
    }
    if (c.status === "WARN") {
      advice.push(c.message);
    }
  }

  // 8. Latency advice
  if (httpResult.durationMs > 3000) {
    advice.push(
      `Response took ${httpResult.durationMs}ms (>3s). Optimize query/indexing or caching to prevent roaming timeouts.`
    );
  }

  const hasFail = validationResults.some((r) => r.status === "FAIL");
  const hasWarn = validationResults.some((r) => r.status === "WARN");
  const status = hasFail ? "FAIL" : hasWarn ? "WARNING" : "PASS";

  const actualSummary = `HTTP ${httpStatus ?? "N/A"} · OCPI ${ocpiStatus ?? "N/A"}${ocpiStatusMessage ? ` (${ocpiStatusMessage})` : ""} · ${httpResult.durationMs}ms`;

  if (!hasFail && !hasWarn) {
    return {
      status: "PASS",
      validationResults,
      actualSummary,
      findings: {
        expected: testCase.expectedResult || `HTTP ${testCase.expectedHttp} / OCPI ${testCase.expectedOcpi}`,
        actual: actualSummary,
        whyFailed: "",
        rootCause: "",
        violatedSpec: "",
        impact: "",
        recommendation: advice.join(" "),
        retestSteps: "",
        missingFields: [],
        invalidFields: [],
        breakingIssues: [],
        advice,
        fieldComparison,
      },
    };
  }

  const failedMessages = validationResults
    .filter((r) => r.status === "FAIL" || r.status === "WARN")
    .map((r) => `[${r.rule}] ${r.message}`);

  return buildFailureEnvelope({
    testCase,
    status,
    validationResults,
    missingFields: [...new Set(missingFields)],
    invalidFields: [...new Set(invalidFields)],
    breakingIssues: [...new Set(breakingIssues)],
    advice: [...new Set(advice)],
    actualSummary,
    whyFailed: failedMessages.join(" | "),
    fieldComparison,
  });
}

function buildFailureEnvelope({
  testCase,
  status,
  validationResults,
  missingFields,
  invalidFields,
  breakingIssues,
  advice,
  actualSummary,
  whyFailed,
  fieldComparison = null,
}) {
  const rca = testCase.rcaTemplate || {};
  const isBreaking =
    status === "FAIL" &&
    (testCase.isBreakingIfFailed || testCase.priority === "P0" || breakingIssues.length > 0);

  return {
    status,
    isBreaking,
    validationResults,
    actualSummary,
    findings: {
      expected: testCase.expectedResult || `HTTP ${testCase.expectedHttp} / OCPI ${testCase.expectedOcpi}`,
      actual: actualSummary,
      whyFailed,
      rootCause:
        (Array.isArray(rca.possibleCauses) && rca.possibleCauses.length
          ? rca.possibleCauses.join(" ")
          : deriveDefaultRootCause(testCase, missingFields, invalidFields)),
      violatedSpec: testCase.specReference || "OCPI 2.2.1 specification",
      impact:
        rca.impact ||
        (isBreaking
          ? "Critical interoperability blocker. Roaming partners may reject requests or fail onboarding."
          : "Partial compliance deviation that can cause edge-case bugs or integration friction."),
      recommendation:
        rca.recommendation ||
        deriveDefaultRecommendation(testCase, missingFields, invalidFields),
      retestSteps:
        rca.retestSteps ||
        `Apply the fix on the client ${testCase.module} endpoint, then click Rerun for ${testCase.testCaseId} to verify.`,
      missingFields,
      invalidFields,
      breakingIssues: isBreaking && !breakingIssues.length ? [whyFailed] : breakingIssues,
      advice: advice.length
        ? advice
        : ["Add automated OCPI 2.2.1 JSON schema validation to CI/CD to prevent regressions."],
      fieldComparison,
    },
  };
}

function deriveDefaultRootCause(testCase, missingFields, invalidFields) {
  if (missingFields.length) {
    return `Response payload is missing mandatory OCPI 2.2.1 field(s): ${missingFields.slice(0, 5).join(", ")}.`;
  }
  if (invalidFields.length) {
    return `One or more fields violate OCPI 2.2.1 data type, enum, or format rules: ${invalidFields.slice(0, 5).join(", ")}.`;
  }
  if (testCase.category === "Negative") {
    return "Input validation or authentication middleware did not reject the malformed/unauthorized request per OCPI 2.2.1 rules.";
  }
  return `Endpoint response did not satisfy the expected assertion for ${testCase.testCaseId}.`;
}

function deriveDefaultRecommendation(testCase, missingFields, invalidFields) {
  if (missingFields.length) {
    return `Populate all required field(s) (${missingFields.slice(0, 5).join(", ")}) according to ${testCase.specReference || "OCPI 2.2.1"}.`;
  }
  if (invalidFields.length) {
    return `Validate and normalize field formats/enums (${invalidFields.slice(0, 5).join(", ")}) before returning responses.`;
  }
  if (testCase.module === "Transport & Security") {
    return "Enforce strict Authorization: Token <base64> checks, request header validation, and graceful JSON parse error handlers (HTTP 400 / OCPI 2001, never 500).";
  }
  return `Update the ${testCase.module} implementation to satisfy: ${testCase.expectedResult}`;
}

module.exports = {
  parseAllowedCodes,
  getHeaderCI,
  validateTariffBusinessRules,
  validateLocationBusinessRules,
  evaluateTestResult,
};
