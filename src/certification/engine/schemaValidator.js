const fs = require("node:fs");
const path = require("node:path");
const Ajv = require("ajv");
const addFormats = require("ajv-formats");

const SCHEMA_DIR = path.join(__dirname, "..", "..", "schemas", "ocpi");

const VERSION_PREFIXES = {
  "2.1.1": "ocpi.2_1_1.",
  "2.2": "ocpi.2_2.",
  "2.2.1": "ocpi.2_2_1.",
  "2.3": "ocpi.2_3",
  "2.3.0": "ocpi.2_3",
};

const ajv = new Ajv({
  allErrors: true,
  strict: false,
  allowUnionTypes: true,
});
addFormats(ajv);

const compiledCache = new Map();
let indexedFiles = null;

function indexSchemaFiles() {
  if (indexedFiles) return indexedFiles;
  indexedFiles = new Set();
  if (fs.existsSync(SCHEMA_DIR)) {
    for (const f of fs.readdirSync(SCHEMA_DIR)) {
      if (f.endsWith(".json")) indexedFiles.add(f);
    }
  }
  return indexedFiles;
}

function getValidator(schemaFilename) {
  if (!schemaFilename) return null;
  if (compiledCache.has(schemaFilename)) return compiledCache.get(schemaFilename);

  const files = indexSchemaFiles();
  if (!files.has(schemaFilename)) return null;

  try {
    const raw = fs.readFileSync(path.join(SCHEMA_DIR, schemaFilename), "utf8");
    const schema = JSON.parse(raw);
    const fn = ajv.compile(schema);
    compiledCache.set(schemaFilename, fn);
    return fn;
  } catch (err) {
    console.warn(`[Certification][Schema] Failed compiling ${schemaFilename}:`, err.message);
    return null;
  }
}

function listSchemasForVersion(ocpiVersion = "2.2.1") {
  const files = [...indexSchemaFiles()];
  const prefix = VERSION_PREFIXES[ocpiVersion] || "ocpi.2_2_1.";
  return files.filter((f) => f.startsWith(prefix) || f === "ocpi.error.json").sort();
}

function validatePayloadAgainstSchema(schemaFilename, payload) {
  const validate = getValidator(schemaFilename);
  if (!validate) {
    return {
      ok: true,
      skipped: true,
      schema: schemaFilename || null,
      errors: [],
      missingFields: [],
      invalidFields: [],
    };
  }

  const ok = validate(payload);
  const errors = (validate.errors || []).map((e) => {
    const instancePath = e.instancePath || "$";
    const missingProp = e.params?.missingProperty;
    let message = e.message || "Schema validation error";
    if (e.keyword === "enum" && Array.isArray(e.params?.allowedValues)) {
      const actualVal = e.data !== undefined ? JSON.stringify(e.data) : undefined;
      message = `${message} (allowed: ${e.params.allowedValues.join(", ")}${actualVal !== undefined ? `; got: ${actualVal}` : ""})`;
    }
    return {
      path: missingProp ? `${instancePath}/${missingProp}`.replace(/^\/\//, "/") : instancePath,
      keyword: e.keyword,
      message,
      params: e.params || {},
    };
  });

  const missingFields = errors
    .filter((e) => e.keyword === "required")
    .map((e) => e.path);
  const invalidFields = errors
    .filter((e) => e.keyword !== "required")
    .map((e) => `${e.path} (${e.message})`);

  return {
    ok: Boolean(ok),
    skipped: false,
    schema: schemaFilename,
    errors,
    missingFields: [...new Set(missingFields)],
    invalidFields: [...new Set(invalidFields)],
  };
}

/**
 * Map a test case module + HTTP method + path pattern to the matching OCPI 2.2.1 schema file.
 */
function resolveSchemaRef(testCase = {}) {
  if (testCase.schemaRef) return testCase.schemaRef;
  const mod = String(testCase.module || "").toLowerCase();
  const method = String(testCase.httpMethod || "GET").toUpperCase();
  const p = String(testCase.endpointSpec || testCase.pathPattern || "").toLowerCase();
  const ver = testCase.ocpiVersion === "2.1.1" ? "2_1_1" : "2_2_1";

  if (mod === "versions" || p.includes("/versions")) {
    return `ocpi.${ver}.versions.response.json`;
  }
  if (p.includes("/2.2.1/")) {
    return `ocpi.${ver}.version_details.response.json`;
  }
  if (mod === "credentials" || p.includes("/credentials")) {
    if (method === "DELETE") return null;
    return `ocpi.${ver}.credentials.response.json`;
  }
  if (mod === "locations") {
    if (p.includes("{connector_id}") || p.includes("{conn_id}")) return `ocpi.${ver}.connector.response.json`;
    if (p.includes("{evse_uid}")) return `ocpi.${ver}.evse.response.json`;
    if (method === "GET" && (p.includes("{location_id}") || p.includes("{loc_id}"))) {
      return `ocpi.${ver}.location.response.json`;
    }
    if (method === "GET") return `ocpi.${ver}.locations.response.json`;
    return `ocpi.${ver}.empty.json`;
  }
  if (mod === "tariffs") {
    if (method === "GET" && p.includes("{tariff_id}")) return `ocpi.${ver}.tariff.response.json`;
    if (method === "GET") return `ocpi.${ver}.tariffs.response.json`;
    return null;
  }
  if (mod === "tokens") {
    if (p.includes("/authorize")) return `ocpi.${ver}.tokens.authorize.response.json`;
    if (method === "GET" && p.includes("{uid}")) return `ocpi.${ver}.token.response.json`;
    if (method === "GET") return `ocpi.${ver}.tokens.response.json`;
    return null;
  }
  if (mod === "sessions") {
    if (p.includes("charging_preferences")) return `ocpi.${ver}.charging_preferences.response.json`;
    if (method === "GET" && p.includes("{session_id}")) return `ocpi.${ver}.session.response.json`;
    if (method === "GET") return `ocpi.${ver}.sessions.response.json`;
    return null;
  }
  if (mod === "cdrs") {
    if (method === "GET" && (p.includes("location") || p.includes("{cdr_id}"))) return `ocpi.${ver}.cdr.response.json`;
    if (method === "GET") return `ocpi.${ver}.cdrs.response.json`;
    return null;
  }
  if (mod === "commands") {
    if (method === "POST" && !p.includes("response_url")) return `ocpi.${ver}.commands.response.json`;
    return null;
  }
  if (mod === "charging profiles") {
    return `ocpi.${ver}.chargingprofiles.response.json`;
  }
  if (mod === "hub client info") {
    if (method === "GET" && p.includes("{cc}")) return `ocpi.${ver}.clientinfo.response.json`;
    if (method === "GET") return `ocpi.${ver}.hubclientinfo.response.json`;
    return null;
  }
  return null;
}

module.exports = {
  listSchemasForVersion,
  validatePayloadAgainstSchema,
  resolveSchemaRef,
};
