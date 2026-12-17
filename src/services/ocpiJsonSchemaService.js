const fs = require("node:fs");
const path = require("node:path");

let Ajv = null;
let addFormats = null;
let ajvLoadError = null;
try {
  Ajv = require("ajv");
  addFormats = require("ajv-formats");
} catch (err) {
  ajvLoadError = err.message;
  console.warn("[OcpiJsonSchema] ajv / ajv-formats not installed yet (run `npm install`). Schema validation API will report unavailable without crashing the server.");
}

const SCHEMA_DIR = path.join(__dirname, "..", "schemas", "ocpi");

const ajv = Ajv
  ? new Ajv({
      allErrors: true,
      strict: false,
      allowUnionTypes: true,
    })
  : null;
if (ajv && addFormats) {
  addFormats(ajv);
}

const compiledValidators = new Map();
const rawSchemas = new Map();
let loadedCount = 0;

/**
 * Pre-load and compile all 53 ocpi.2_2_1.*.json schemas + ocpi.error.json once.
 */
function ensureSchemasLoaded() {
  if (loadedCount > 0 || !ajv) return;
  if (!fs.existsSync(SCHEMA_DIR)) {
    console.warn("[OcpiJsonSchema] Schema directory not found:", SCHEMA_DIR);
    return;
  }
  const files = fs
    .readdirSync(SCHEMA_DIR)
    .filter((f) => (f.startsWith("ocpi.2_2_1.") && f.endsWith(".json")) || f === "ocpi.error.json")
    .sort();

  for (const filename of files) {
    try {
      const raw = fs.readFileSync(path.join(SCHEMA_DIR, filename), "utf8");
      const schema = JSON.parse(raw);
      const validateFn = ajv.compile(schema);
      compiledValidators.set(filename, validateFn);
      rawSchemas.set(filename, schema);
      loadedCount += 1;
    } catch (err) {
      console.warn(`[OcpiJsonSchema] Failed to compile ${filename}:`, err.message);
    }
  }
  console.log(`[OcpiJsonSchema] Loaded and compiled ${loadedCount} OCPI 2.2.1 JSON schema files.`);
}

function getLoadedSchemaCount() {
  ensureSchemasLoaded();
  return loadedCount;
}

function getLoadedSchemaNames() {
  ensureSchemasLoaded();
  return [...compiledValidators.keys()];
}

function getRawSchema(schemaName) {
  ensureSchemasLoaded();
  return rawSchemas.get(String(schemaName || "")) || null;
}

function validateAgainstSchema(schemaName, payload) {
  if (!ajv) {
    return {
      ok: false,
      schema: String(schemaName || ""),
      errors: [{ path: "$", message: `Ajv is not installed on this server (${ajvLoadError || "missing dependency"}). Run 'npm install' and restart.` }],
    };
  }
  ensureSchemasLoaded();
  const key = String(schemaName || "").trim();
  if (!compiledValidators.has(key)) {
    return {
      ok: false,
      schema: key,
      errors: [{ path: "$", message: `Unknown OCPI 2.2.1 schema "${key}".` }],
    };
  }
  const parsed = parseJsonBody(payload);
  if (parsed.invalidJson) {
    return {
      ok: false,
      schema: key,
      errors: [{ path: "$", message: "Input is not valid JSON." }],
    };
  }
  if (parsed.empty) {
    return {
      ok: false,
      schema: key,
      errors: [{ path: "$", message: "Please paste a JSON payload to validate." }],
    };
  }
  const res = runSchema(key, parsed.value);
  return {
    ok: res.ok,
    schema: key,
    errors: res.errors,
  };
}

function cleanPathname(rawUrl) {
  if (!rawUrl) return "";
  try {
    const u = String(rawUrl).startsWith("http")
      ? new URL(String(rawUrl))
      : new URL(String(rawUrl), "http://local");
    return u.pathname.replace(/\/+$/, "").toLowerCase();
  } catch {
    return String(rawUrl).split("?")[0].replace(/\/+$/, "").toLowerCase();
  }
}

/**
 * Resolve which ocpi.2_2_1.*.json schema files apply to the request and response.
 */
function resolveSchemasForEndpoint(method, url, moduleHint) {
  const m = String(method || "GET").toUpperCase();
  const p = cleanPathname(url);
  const mod = String(moduleHint || "").toLowerCase();
  const isPatch = m === "PATCH";

  // 1. Versions & Version Details
  if (p.endsWith("/versions") || mod === "versions") {
    return {
      requestSchema: null,
      responseSchema: "ocpi.2_2_1.versions.response.json",
    };
  }
  if (/\/(2\.2\.1|2\.2)(\/details)?$/.test(p)) {
    return {
      requestSchema: null,
      responseSchema: "ocpi.2_2_1.version_details.response.json",
    };
  }

  // 2. Credentials
  if (p.includes("/credentials") || mod === "credentials") {
    return {
      requestSchema: ["POST", "PUT"].includes(m) ? "ocpi.2_2_1.credentials.json" : null,
      responseSchema: m !== "DELETE" ? "ocpi.2_2_1.credentials.response.json" : null,
    };
  }

  // 3. Commands
  if (p.includes("/commands") || mod === "commands") {
    const cmdRoutes = [
      ["start_session", "ocpi.2_2_1.commands.start_session.request.json"],
      ["stop_session", "ocpi.2_2_1.commands.stop_session.request.json"],
      ["reserve_now", "ocpi.2_2_1.commands.reserve_now.request.json"],
      ["cancel_reservation", "ocpi.2_2_1.commands.cancel_reservation.request.json"],
      ["unlock_connector", "ocpi.2_2_1.commands.unlock_connector.request.json"],
    ];
    for (const [slug, reqSchema] of cmdRoutes) {
      if (p.includes(`/${slug}`)) {
        const isCallback = new RegExp(`/${slug}/[^/]+$`).test(p);
        if (isCallback) {
          return { requestSchema: "ocpi.2_2_1.commands.result.json", responseSchema: null };
        }
        return { requestSchema: reqSchema, responseSchema: "ocpi.2_2_1.commands.response.json" };
      }
    }
    return { requestSchema: null, responseSchema: "ocpi.2_2_1.commands.response.json" };
  }

  // 4. Charging Profiles
  if (p.includes("/chargingprofiles") || mod === "chargingprofiles") {
    if (p.includes("active_charging_profile")) {
      return { requestSchema: "ocpi.2_2_1.chargingprofiles.active_charging_profile.result.json", responseSchema: null };
    }
    if (p.includes("clear_profile")) {
      return { requestSchema: "ocpi.2_2_1.chargingprofiles.clear_profile.result.json", responseSchema: null };
    }
    if (p.includes("charging_profile")) {
      return { requestSchema: "ocpi.2_2_1.chargingprofiles.charging_profile.result.json", responseSchema: null };
    }
    return {
      requestSchema: m === "PUT" ? "ocpi.2_2_1.chargingprofiles.json" : null,
      responseSchema: "ocpi.2_2_1.chargingprofiles.response.json",
    };
  }

  // 5. Locations / EVSE / Connector
  if (p.includes("/locations") || mod === "locations") {
    const afterLoc = p.split("/locations")[1] || "";
    const segs = afterLoc.split("/").filter(Boolean);
    const isEmspPath = p.includes("/emsp/");
    const depthOffset = isEmspPath ? 2 : 0;
    const resourceDepth = Math.max(0, segs.length - depthOffset);

    if (resourceDepth >= 3) {
      return {
        requestSchema: m === "PUT" ? "ocpi.2_2_1.connector.json" : isPatch ? "ocpi.2_2_1.connector.partial.json" : null,
        responseSchema: m === "GET" ? "ocpi.2_2_1.connector.response.json" : null,
      };
    }
    if (resourceDepth === 2) {
      return {
        requestSchema: m === "PUT" ? "ocpi.2_2_1.evse.json" : isPatch ? "ocpi.2_2_1.evse.partial.json" : null,
        responseSchema: m === "GET" ? "ocpi.2_2_1.evse.response.json" : null,
      };
    }
    if (resourceDepth === 1) {
      return {
        requestSchema: m === "PUT" ? "ocpi.2_2_1.location.json" : isPatch ? "ocpi.2_2_1.location.partial.json" : null,
        responseSchema: m === "GET" ? "ocpi.2_2_1.location.response.json" : null,
      };
    }
    return {
      requestSchema: m === "PUT" || m === "POST" ? "ocpi.2_2_1.location.json" : null,
      responseSchema: m === "GET" ? "ocpi.2_2_1.locations.response.json" : null,
    };
  }

  // 6. Tariffs
  if (p.includes("/tariffs") || mod === "tariffs") {
    const after = (p.split("/tariffs")[1] || "").split("/").filter(Boolean);
    const isList = m === "GET" && after.length === 0;
    return {
      requestSchema: m === "PUT" ? "ocpi.2_2_1.tariff.json" : isPatch ? "ocpi.2_2_1.tariff.partial.json" : null,
      responseSchema: isList ? "ocpi.2_2_1.tariffs.response.json" : m === "GET" ? "ocpi.2_2_1.tariff.response.json" : null,
    };
  }

  // 7. Tokens
  if (p.includes("/tokens") || mod === "tokens") {
    if (p.endsWith("/authorize")) {
      return { requestSchema: null, responseSchema: null };
    }
    const after = (p.split("/tokens")[1] || "").split("/").filter(Boolean);
    const isList = m === "GET" && after.length === 0;
    return {
      requestSchema: m === "PUT" ? "ocpi.2_2_1.token.json" : isPatch ? "ocpi.2_2_1.token.partial.json" : null,
      responseSchema: isList ? "ocpi.2_2_1.tokens.response.json" : m === "GET" ? "ocpi.2_2_1.token.response.json" : null,
    };
  }

  // 8. Sessions
  if (p.includes("/sessions") || mod === "sessions") {
    const after = (p.split("/sessions")[1] || "").split("/").filter(Boolean);
    const isList = m === "GET" && after.length === 0;
    return {
      requestSchema: m === "PUT" ? "ocpi.2_2_1.session.json" : isPatch ? "ocpi.2_2_1.session.partial.json" : null,
      responseSchema: isList ? "ocpi.2_2_1.sessions.response.json" : m === "GET" ? "ocpi.2_2_1.session.response.json" : null,
    };
  }

  // 9. CDRs
  if (p.includes("/cdrs") || mod === "cdrs") {
    const after = (p.split("/cdrs")[1] || "").split("/").filter(Boolean);
    const isList = m === "GET" && after.length === 0;
    return {
      requestSchema: m === "POST" || m === "PUT" ? "ocpi.2_2_1.cdr.json" : isPatch ? "ocpi.2_2_1.cdr.partial.json" : null,
      responseSchema: isList ? "ocpi.2_2_1.cdrs.response.json" : m === "GET" ? "ocpi.2_2_1.cdr.response.json" : null,
    };
  }

  // 10. HubClientInfo
  if (p.includes("/hubclientinfo") || mod === "hubclientinfo") {
    const after = (p.split("/hubclientinfo")[1] || "").split("/").filter(Boolean);
    const isList = m === "GET" && after.length === 0;
    return {
      requestSchema: m === "PUT" ? "ocpi.2_2_1.hubclientinfo.json" : null,
      responseSchema: isList ? "ocpi.2_2_1.hubclientinfos.json" : m === "GET" ? "ocpi.2_2_1.hubclientinfo.response.json" : null,
    };
  }

  return { requestSchema: null, responseSchema: null };
}

function formatAjvErrors(ajvErrors = []) {
  const seen = new Set();
  const formatted = [];

  for (const e of ajvErrors) {
    // Skip redundant wrapper "must match a schema in anyOf" when a more specific error at same path exists
    if (e.keyword === "anyOf") continue;
    const rawPath = e.instancePath ? "$" + e.instancePath.replace(/\//g, ".") : "$";
    let msg = e.message || "Schema validation error";
    if (e.keyword === "additionalProperties" && e.params?.additionalProperty) {
      msg = `Unexpected property "${e.params.additionalProperty}" (not in OCPI 2.2.1 schema)`;
    } else if (e.keyword === "enum" && Array.isArray(e.params?.allowedValues)) {
      const sample = e.params.allowedValues.slice(0, 6).join(", ");
      msg = `Must be one of: ${sample}${e.params.allowedValues.length > 6 ? "…" : ""}`;
    } else if (e.keyword === "required" && e.params?.missingProperty) {
      msg = `Missing required property "${e.params.missingProperty}"`;
    }
    const dedupeKey = `${rawPath}|${msg}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    formatted.push({ path: rawPath, message: msg });
    if (formatted.length >= 25) break;
  }

  // If all errors were anyOf (rare), include them so we never return empty errors on failure
  if (!formatted.length && ajvErrors.length) {
    for (const e of ajvErrors.slice(0, 10)) {
      const rawPath = e.instancePath ? "$" + e.instancePath.replace(/\//g, ".") : "$";
      formatted.push({ path: rawPath, message: e.message || "Does not match OCPI 2.2.1 schema" });
    }
  }
  return formatted;
}

function checkOcpiHeaders(headers) {
  const warnings = [];
  if (!headers || typeof headers !== "object") return warnings;
  const lower = {};
  for (const [k, v] of Object.entries(headers)) {
    lower[String(k).toLowerCase()] = v;
  }
  if (!lower["authorization"]) {
    warnings.push({ path: "headers.Authorization", message: "Missing Authorization header (Token <base64>)" });
  }
  if (!lower["x-request-id"]) {
    warnings.push({ path: "headers.X-Request-ID", message: "Missing recommended OCPI 2.2.1 X-Request-ID header" });
  }
  if (!lower["x-correlation-id"]) {
    warnings.push({ path: "headers.X-Correlation-ID", message: "Missing recommended OCPI 2.2.1 X-Correlation-ID header" });
  }
  return warnings;
}

function parseJsonBody(body) {
  if (body === null || body === undefined || body === "") return { empty: true, value: null };
  if (typeof body === "string") {
    try {
      return { empty: false, value: JSON.parse(body) };
    } catch {
      return { empty: false, invalidJson: true, value: null };
    }
  }
  return { empty: false, value: body };
}

function runSchema(schemaName, payload) {
  ensureSchemasLoaded();
  const fn = compiledValidators.get(schemaName);
  if (!fn) return { ok: true, errors: [] };
  const ok = fn(payload);
  return {
    ok: Boolean(ok),
    errors: ok ? [] : formatAjvErrors(fn.errors || []),
  };
}

function validateEnvelopeOnly(payload) {
  const errors = [];
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    errors.push({ path: "$", message: "OCPI 2.2.1 response must be a JSON object envelope" });
    return errors;
  }
  if (typeof payload.status_code !== "number" || !Number.isInteger(payload.status_code) || payload.status_code < 1000 || payload.status_code > 4999) {
    errors.push({ path: "$.status_code", message: "Missing or invalid OCPI status_code (integer 1000–4999)" });
  }
  if (typeof payload.timestamp !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/.test(payload.timestamp)) {
    errors.push({ path: "$.timestamp", message: "Missing or invalid RFC 3339 timestamp" });
  }
  return errors;
}

/**
 * Validate a single OCPI transaction (both INBOUND and OUTBOUND) against the 53 official 2.2.1 JSON schemas.
 */
function validateTransactionWithJsonSchemas(tx) {
  ensureSchemasLoaded();
  const req = tx?.request || null;
  const res = tx?.response || null;
  const resolved = resolveSchemasForEndpoint(req?.method, req?.url, tx?.module);

  // 1. Validate Request
  const reqWarnings = checkOcpiHeaders(req?.headers);
  let reqErrors = [];
  let reqSchemaLabel = resolved.requestSchema || `${String(req?.method || "GET").toUpperCase()} · No body schema`;

  if (req && resolved.requestSchema) {
    const parsed = parseJsonBody(req.body);
    if (parsed.invalidJson) {
      reqErrors.push({ path: "$", message: "Request body is not valid JSON" });
    } else if (parsed.empty) {
      reqErrors.push({ path: "$", message: `Missing JSON request body for ${resolved.requestSchema}` });
    } else {
      const r = runSchema(resolved.requestSchema, parsed.value);
      reqErrors = r.errors;
    }
  }

  const requestResult = !req
    ? { status: "SKIPPED", schema: "—", engine: "AJV_2_2_1", errors: [], warnings: [] }
    : {
        status: reqErrors.length ? "INVALID" : reqWarnings.length ? "WARN" : "VALID",
        schema: reqSchemaLabel,
        engine: "AJV_2_2_1",
        errors: reqErrors,
        warnings: reqWarnings,
      };

  // 2. Validate Response
  let resErrors = [];
  let resSchemaLabel = resolved.responseSchema || "OCPI 2.2.1 Envelope";

  if (res) {
    const parsed = parseJsonBody(res.body);
    if (parsed.invalidJson) {
      resErrors.push({ path: "$", message: "Response body is not valid JSON" });
    } else if (parsed.empty) {
      resErrors.push({ path: "$", message: "Empty response body (expected OCPI 2.2.1 JSON envelope)" });
    } else {
      const payload = parsed.value;
      const isOcpiError = payload && typeof payload === "object" && typeof payload.status_code === "number" && payload.status_code >= 2000;

      if (isOcpiError && compiledValidators.has("ocpi.error.json")) {
        resSchemaLabel = "ocpi.error.json";
        resErrors = runSchema("ocpi.error.json", payload).errors;
      } else if (resolved.responseSchema && compiledValidators.has(resolved.responseSchema)) {
        resErrors = runSchema(resolved.responseSchema, payload).errors;
      } else {
        resErrors = validateEnvelopeOnly(payload);
      }
    }
  }

  const responseResult = !res
    ? { status: "SKIPPED", schema: "No Response", engine: "AJV_2_2_1", errors: [], warnings: [] }
    : {
        status: resErrors.length ? "INVALID" : "VALID",
        schema: resSchemaLabel,
        engine: "AJV_2_2_1",
        errors: resErrors,
        warnings: [],
      };

  const totalErrors = requestResult.errors.length + responseResult.errors.length;
  const totalWarnings = requestResult.warnings.length + responseResult.warnings.length;
  const overall = totalErrors > 0 ? "INVALID" : totalWarnings > 0 ? "WARN" : "VALID";

  return {
    id: tx?.id || tx?.requestId || null,
    engine: "AJV_2_2_1",
    schemasLoaded: loadedCount,
    overall,
    totalErrors,
    totalWarnings,
    request: requestResult,
    response: responseResult,
  };
}

module.exports = {
  ensureSchemasLoaded,
  getLoadedSchemaCount,
  getLoadedSchemaNames,
  getRawSchema,
  validateAgainstSchema,
  resolveSchemasForEndpoint,
  validateTransactionWithJsonSchemas,
};
