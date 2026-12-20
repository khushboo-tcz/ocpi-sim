const { buildOcpiHeaders, executeHttpRequest } = require("../engine/httpClient");
const { validatePayloadAgainstSchema } = require("../engine/schemaValidator");
const { getDecryptedAuthForExecution } = require("./certProjectService");
const { getConfigValue } = require("./certConfigService");

const EXPECTED_CPO_ROLES = {
  locations: "SENDER",
  tariffs: "SENDER",
  sessions: "SENDER",
  cdrs: "SENDER",
  tokens: "RECEIVER",
  commands: "RECEIVER",
};

const EXPECTED_EMSP_ROLES = {
  locations: "RECEIVER",
  tariffs: "RECEIVER",
  sessions: "RECEIVER",
  cdrs: "RECEIVER",
  tokens: "SENDER",
  commands: "SENDER",
};

async function runConnectivityCheck(projectDoc) {
  const settings = (await getConfigValue("platform_settings", {})) || {};
  const timeoutMs = Number(settings.defaultTimeoutMs) || 15000;
  const auth = getDecryptedAuthForExecution(projectDoc);
  const versionsUrl = projectDoc.ocpiConfig.versionsUrl;
  const targetVersion = projectDoc.ocpiConfig.version || "2.2.1";
  const targetRole = projectDoc.ocpiConfig.role || "CPO";
  const checks = [];

  const pushCheck = (name, status, message, detail = null) => {
    checks.push({ name, status, message, detail, checkedAt: new Date().toISOString() });
  };

  // 1. Versions endpoint discovery
  const verHeaders = buildOcpiHeaders({
    token: auth.activeToken,
    authScheme: auth.authScheme,
    tokenHeaderEncoding: auth.tokenHeaderEncoding,
    includeTracing: true,
    customHeaderName: auth.customHeaderName,
    customHeaderValue: auth.customHeaderValue,
  });

  const verRes = await executeHttpRequest({ method: "GET", url: versionsUrl, headers: verHeaders, timeoutMs });
  if (!verRes.ok) {
    pushCheck("1. Versions Endpoint Reachability", "FAIL", `Cannot reach ${versionsUrl}: ${verRes.errorMessage}`, { error: verRes.networkError });
    return finalizeCheck(projectDoc, checks);
  }
  pushCheck(
    "1. Versions Endpoint Reachability",
    verRes.response.httpStatus < 500 ? "PASS" : "FAIL",
    `HTTP ${verRes.response.httpStatus} in ${verRes.durationMs}ms`,
    { httpStatus: verRes.response.httpStatus, durationMs: verRes.durationMs }
  );

  // 2. Response status & OCPI JSON structure
  const body = verRes.response.body;
  const isEnvelope =
    body &&
    typeof body === "object" &&
    typeof body.status_code === "number" &&
    typeof body.timestamp === "string";
  pushCheck(
    "2. OCPI Response Structure",
    isEnvelope && body.status_code === 1000 ? "PASS" : "FAIL",
    isEnvelope
      ? `status_code=${body.status_code}, timestamp=${body.timestamp}`
      : "Response is not a valid OCPI JSON envelope.",
    { httpStatus: verRes.response.httpStatus, ocpiStatus: verRes.response.ocpiStatus }
  );

  // 3. Schema check on /versions
  const verSchema = validatePayloadAgainstSchema("ocpi.2_2_1.versions.response.json", body);
  pushCheck(
    "3. Versions Schema Validation",
    verSchema.ok ? "PASS" : "FAIL",
    verSchema.ok
      ? "Matches ocpi.2_2_1.versions.response.json"
      : `${verSchema.errors.length} schema issue(s): ${verSchema.errors.slice(0, 3).map((e) => `${e.path}: ${e.message}`).join("; ")}`
  );

  // 4. OCPI version compatibility
  const versionsList = Array.isArray(body?.data) ? body.data : [];
  const matchedVersion = versionsList.find((v) => String(v?.version) === String(targetVersion));
  const hasDeprecated22 = versionsList.some((v) => String(v?.version) === "2.2");
  let versionUrlMismatch = null;
  if (matchedVersion?.url) {
    projectDoc.ocpiConfig.discoveredVersionDetailsUrl = matchedVersion.url;
    const segMatches = String(matchedVersion.url).match(/\/(\d+\.\d+(?:\.\d+)?)(?:\/|$|\?)/g);
    if (segMatches && !segMatches.some((seg) => seg.includes(`/${targetVersion}/`) || seg.endsWith(`/${targetVersion}`))) {
      versionUrlMismatch = `Version "${targetVersion}" and URL "${matchedVersion.url}" do not match.`;
    }
  }
  const compatWarnings = [];
  if (hasDeprecated22) compatWarnings.push('partner also advertises DEPRECATED version "2.2" — allowed, recommend migrating to "2.2.1"');
  if (versionUrlMismatch) compatWarnings.push(versionUrlMismatch);
  pushCheck(
    "4. OCPI Version Compatibility",
    matchedVersion && matchedVersion.url ? (compatWarnings.length ? "WARN" : "PASS") : "FAIL",
    matchedVersion
      ? `Found OCPI ${targetVersion} at ${matchedVersion.url}${compatWarnings.length ? ` (Warning: ${compatWarnings.join("; ")})` : ""}`
      : `Target version ${targetVersion} not advertised. Found: ${versionsList.map((v) => v?.version).join(", ") || "none"}`
  );

  // 5. Authentication validation (missing Authorization must be rejected)
  const unauthRes = await executeHttpRequest({
    method: "GET",
    url: versionsUrl,
    headers: buildOcpiHeaders({ omitAuthorization: true, includeTracing: true }),
    timeoutMs: Math.min(timeoutMs, 8000),
  });
  const rejectsMissingAuth =
    unauthRes.ok && (unauthRes.response.httpStatus === 401 || unauthRes.response.httpStatus === 403 || unauthRes.response.ocpiStatus === 2001);
  pushCheck(
    "5. Missing Auth Rejection",
    rejectsMissingAuth ? "PASS" : "WARN",
    unauthRes.ok
      ? `Without Authorization header returned HTTP ${unauthRes.response.httpStatus} / OCPI ${unauthRes.response.ocpiStatus ?? "N/A"}`
      : `Could not verify unauthenticated rejection: ${unauthRes.errorMessage}`
  );

  // 6. Token validation (invalid token must be rejected)
  const badTokRes = await executeHttpRequest({
    method: "GET",
    url: versionsUrl,
    headers: buildOcpiHeaders({
      token: "invalid-certification-probe-token",
      authScheme: "Token",
      tokenHeaderEncoding: "BASE64",
    }),
    timeoutMs: Math.min(timeoutMs, 8000),
  });
  const rejectsBadTok =
    badTokRes.ok && (badTokRes.response.httpStatus === 401 || badTokRes.response.httpStatus === 403);
  pushCheck(
    "6. Invalid Token Rejection",
    rejectsBadTok ? "PASS" : "WARN",
    badTokRes.ok
      ? `Invalid token returned HTTP ${badTokRes.response.httpStatus} / OCPI ${badTokRes.response.ocpiStatus ?? "N/A"}`
      : `Could not verify invalid token rejection: ${badTokRes.errorMessage}`
  );

  // 7. HTTP method validation (DELETE /versions should return 405)
  const methodRes = await executeHttpRequest({
    method: "DELETE",
    url: versionsUrl,
    headers: verHeaders,
    timeoutMs: Math.min(timeoutMs, 8000),
  });
  pushCheck(
    "7. HTTP Method Validation",
    methodRes.ok && (methodRes.response.httpStatus === 405 || methodRes.response.httpStatus === 404)
      ? "PASS"
      : "WARN",
    methodRes.ok
      ? `DELETE /versions returned HTTP ${methodRes.response.httpStatus} (expected 405)`
      : `Could not test unsupported method: ${methodRes.errorMessage}`
  );

  // 8. Version details & Endpoint discovery
  let endpoints = [];
  if (matchedVersion?.url) {
    const detRes = await executeHttpRequest({
      method: "GET",
      url: matchedVersion.url,
      headers: verHeaders,
      timeoutMs,
    });
    if (detRes.ok && detRes.response.httpStatus === 200 && detRes.response.body?.data?.endpoints) {
      endpoints = detRes.response.body.data.endpoints;
      const detSchema = validatePayloadAgainstSchema(
        "ocpi.2_2_1.version_details.response.json",
        detRes.response.body
      );
      pushCheck(
        "8. Version Details & Endpoint Discovery",
        detSchema.ok ? "PASS" : "WARN",
        `Discovered ${endpoints.length} endpoint(s). Schema: ${detSchema.ok ? "valid" : `${detSchema.errors.length} issue(s)`}.`,
        { endpoints }
      );

      // Save discovered endpoints on project
      projectDoc.ocpiConfig.discoveredEndpoints = endpoints.map((e) => ({
        identifier: e.identifier,
        role: e.role,
        url: e.url,
      }));
      const credEp = endpoints.find((e) => e.identifier === "credentials");
      if (credEp?.url && !projectDoc.ocpiConfig.credentialsUrl) {
        projectDoc.ocpiConfig.credentialsUrl = credEp.url;
      }

      // 9. Role-specific module interface verification
      const expectedRoles = targetRole === "CPO" ? EXPECTED_CPO_ROLES : targetRole === "EMSP" ? EXPECTED_EMSP_ROLES : {};
      const mismatches = [];
      for (const [mod, expRole] of Object.entries(expectedRoles)) {
        const found = endpoints.find((e) => e.identifier === mod && e.role === expRole);
        if (!found) mismatches.push(`${mod}:${expRole}`);
      }
      pushCheck(
        "9. Role Interface Compliance",
        mismatches.length === 0 ? "PASS" : "WARN",
        mismatches.length === 0
          ? `All standard ${targetRole} module interfaces advertised with expected SENDER/RECEIVER roles.`
          : `Missing/mismatched ${targetRole} interface(s): ${mismatches.join(", ")}`
      );

      // 10. Credentials endpoint availability check
      const hasCreds = endpoints.some((e) => e.identifier === "credentials");
      pushCheck(
        "10. Credentials Exchange Readiness",
        hasCreds ? "PASS" : "FAIL",
        hasCreds
          ? `Credentials endpoint advertised (${credEp?.url}).`
          : "Mandatory `credentials` endpoint is missing from OCPI 2.2.1 version details."
      );
    } else {
      pushCheck(
        "8. Version Details & Endpoint Discovery",
        "FAIL",
        detRes.ok
          ? `HTTP ${detRes.response.httpStatus} / OCPI ${detRes.response.ocpiStatus ?? "N/A"} from ${matchedVersion.url}`
          : `Network error: ${detRes.errorMessage}`
      );
      pushCheck("9. Role Interface Compliance", "FAIL", "Skipped because version details failed.");
      pushCheck("10. Credentials Exchange Readiness", "FAIL", "Skipped because version details failed.");
    }
  } else {
    pushCheck("8. Version Details & Endpoint Discovery", "FAIL", `No ${targetVersion} URL available to discover endpoints.`);
    pushCheck("9. Role Interface Compliance", "FAIL", "Skipped.");
    pushCheck("10. Credentials Exchange Readiness", "FAIL", "Skipped.");
  }

  return finalizeCheck(projectDoc, checks);
}

async function finalizeCheck(projectDoc, checks) {
  const hasFail = checks.some((c) => c.status === "FAIL");
  const hasWarn = checks.some((c) => c.status === "WARN");
  const overallStatus = hasFail ? "FAIL" : hasWarn ? "WARN" : "PASS";
  const passCount = checks.filter((c) => c.status === "PASS").length;
  const summary = `${passCount}/${checks.length} checks passed (${overallStatus}).`;

  projectDoc.lastConnectivityCheck = {
    checkedAt: new Date(),
    overallStatus,
    summary,
    checks,
  };
  if (projectDoc.status === "DRAFT") {
    projectDoc.status = "CONNECTIVITY_CHECK";
  }
  await projectDoc.save();
  return projectDoc.lastConnectivityCheck;
}

module.exports = {
  runConnectivityCheck,
};
