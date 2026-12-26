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

/**
 * Built-in OCPI 2.2.1 response envelope schemas for endpoints whose response
 * wrapper JSON file is not present in src/schemas/ocpi/.
 */
const INLINE_SCHEMAS = {
  "inline:ocpi.2_2_1.empty.response": {
    type: "object",
    properties: {
      data: { type: ["object", "array", "string", "number", "boolean", "null"] },
      status_code: { type: "integer", minimum: 1000, maximum: 1999 },
      status_message: { type: ["string", "null"] },
      timestamp: { type: "string", format: "date-time" },
    },
    required: ["status_code", "timestamp"],
  },
  "inline:ocpi.2_2_1.tokens.authorize.response": {
    type: "object",
    properties: {
      data: {
        type: "object",
        properties: {
          allowed: {
            type: "string",
            enum: ["ALLOWED", "BLOCKED", "EXPIRED", "NO_CREDIT", "NOT_ALLOWED"],
          },
          token: { type: "object" },
          location: { type: ["object", "null"] },
          authorization_reference: { type: ["string", "null"], maxLength: 36 },
          info: { type: ["object", "null"] },
        },
        required: ["allowed", "token"],
      },
      status_code: { type: "integer", minimum: 1000, maximum: 1999 },
      status_message: { type: ["string", "null"] },
      timestamp: { type: "string", format: "date-time" },
    },
    required: ["data", "status_code", "timestamp"],
  },
  "inline:ocpi.2_2_1.charging_preferences.response": {
    type: "object",
    properties: {
      data: {
        type: "string",
        enum: [
          "ACCEPTED",
          "DEPARTURE_REQUIRED",
          "ENERGY_NEED_REQUIRED",
          "NOT_POSSIBLE",
          "PROFILE_TYPE_NOT_SUPPORTED",
        ],
      },
      status_code: { type: "integer", minimum: 1000, maximum: 1999 },
      status_message: { type: ["string", "null"] },
      timestamp: { type: "string", format: "date-time" },
    },
    required: ["data", "status_code", "timestamp"],
  },
  "inline:ocpi.2_2_1.hubclientinfos.response": {
    type: "object",
    properties: {
      data: {
        type: "array",
        items: {
          type: "object",
          properties: {
            party_id: { type: "string", minLength: 1, maxLength: 3 },
            country_code: { type: "string", minLength: 2, maxLength: 2 },
            role: {
              type: "string",
              enum: ["CPO", "EMSP", "HUB", "NAP", "NSP", "OTHER", "SCSP"],
            },
            status: {
              type: "string",
              enum: ["CONNECTED", "OFFLINE", "PLANNED", "SUSPENDED"],
            },
            last_updated: { type: "string", format: "date-time" },
          },
          required: ["party_id", "country_code", "role", "status", "last_updated"],
        },
      },
      status_code: { type: "integer", minimum: 1000, maximum: 1999 },
      status_message: { type: ["string", "null"] },
      timestamp: { type: "string", format: "date-time" },
    },
    required: ["data", "status_code", "timestamp"],
  },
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

function getValidator(schemaName) {
  if (!schemaName) return null;
  if (compiledCache.has(schemaName)) return compiledCache.get(schemaName);

  if (INLINE_SCHEMAS[schemaName]) {
    try {
      const fn = ajv.compile(INLINE_SCHEMAS[schemaName]);
      compiledCache.set(schemaName, fn);
      return fn;
    } catch (err) {
      console.warn(`[Certification][Schema] Failed compiling inline ${schemaName}:`, err.message);
      return null;
    }
  }

  const files = indexSchemaFiles();
  if (!files.has(schemaName)) return null;

  try {
    const raw = fs.readFileSync(path.join(SCHEMA_DIR, schemaName), "utf8");
    const schema = JSON.parse(raw);
    const fn = ajv.compile(schema);
    compiledCache.set(schemaName, fn);
    return fn;
  } catch (err) {
    console.warn(`[Certification][Schema] Failed compiling ${schemaName}:`, err.message);
    return null;
  }
}

function listSchemasForVersion(ocpiVersion = "2.2.1") {
  const files = [...indexSchemaFiles()];
  const prefix = VERSION_PREFIXES[ocpiVersion] || "ocpi.2_2_1.";
  return files.filter((f) => f.startsWith(prefix) || f === "ocpi.error.json").sort();
}

function hasSchema(schemaName) {
  if (!schemaName) return false;
  if (INLINE_SCHEMAS[schemaName]) return true;
  return indexSchemaFiles().has(schemaName);
}

/**
 * Extract pure OCPI 2.2.1 mandatory vs extra-field comparison from a schema & response payload.
 * Resolves the schema's top-level envelope & `data` object (when `data` is an object or array of objects).
 */
function buildFieldComparison(schemaObj, payload, extraFieldPaths = []) {
  const result = {
    envelopeRequired: [],
    dataRequired: [],
    mandatoryPresent: [],
    mandatoryMissing: [],
    mandatoryTotal: 0,
    extraFields: [...new Set(extraFieldPaths)],
  };
  if (!schemaObj || !payload || typeof payload !== "object") return result;

  // Unwrap draft-07 $ref -> #/definitions/...
  let root = schemaObj;
  if (schemaObj.$ref && schemaObj.definitions) {
    const refName = schemaObj.$ref.replace(/^#\/definitions\//, "");
    if (schemaObj.definitions[refName]) root = schemaObj.definitions[refName];
  }

  const envReq = Array.isArray(root.required) ? root.required : [];
  result.envelopeRequired = envReq;
  for (const k of envReq) {
    if (Object.prototype.hasOwnProperty.call(payload, k) && payload[k] !== undefined) {
      result.mandatoryPresent.push(k);
    } else {
      result.mandatoryMissing.push(k);
    }
  }

  let dataSchema = root.properties?.data;
  if (dataSchema?.$ref && schemaObj.definitions) {
    const dName = dataSchema.$ref.replace(/^#\/definitions\//, "");
    if (schemaObj.definitions[dName]) dataSchema = schemaObj.definitions[dName];
  }

  const sampleData = Array.isArray(payload.data) ? payload.data[0] : payload.data;
  let objSchema = dataSchema;
  if (dataSchema?.type === "array" && dataSchema.items) {
    objSchema = dataSchema.items;
    if (objSchema.$ref && schemaObj.definitions) {
      const iName = objSchema.$ref.replace(/^#\/definitions\//, "");
      if (schemaObj.definitions[iName]) objSchema = schemaObj.definitions[iName];
    }
  }

  if (objSchema && Array.isArray(objSchema.required)) {
    result.dataRequired = objSchema.required;
    const prefix = Array.isArray(payload.data) ? "data[0]." : "data.";
    for (const k of objSchema.required) {
      if (sampleData && typeof sampleData === "object" && Object.prototype.hasOwnProperty.call(sampleData, k) && sampleData[k] !== undefined) {
        result.mandatoryPresent.push(`${prefix}${k}`);
      } else {
        result.mandatoryMissing.push(`${prefix}${k}`);
      }
    }
  }

  result.mandatoryTotal = result.mandatoryPresent.length + result.mandatoryMissing.length;
  return result;
}

function validatePayloadAgainstSchema(schemaFilename, payload) {
  const validate = getValidator(schemaFilename);
  if (!validate) {
    return {
      ok: true,
      coreOk: true,
      skipped: true,
      schema: schemaFilename || null,
      errors: [],
      coreErrors: [],
      extraFields: [],
      missingFields: [],
      invalidFields: [],
      fieldComparison: null,
    };
  }

  const ok = validate(payload);
  const errors = (validate.errors || []).map((e) => {
    const instancePath = e.instancePath || "$";
    const missingProp = e.params?.missingProperty;
    const extraProp = e.params?.additionalProperty;
    let message = e.message || "Schema validation error";
    let fieldPath = instancePath;

    if (missingProp) {
      fieldPath = `${instancePath}/${missingProp}`.replace(/^\/\//, "/");
    } else if (e.keyword === "additionalProperties" && extraProp) {
      fieldPath = `${instancePath === "$" ? "$." : `${instancePath}.`}${extraProp}`;
      message = `Extra field "${extraProp}" is not part of pure OCPI 2.2.1 schema (not required)`;
    } else if (e.keyword === "enum" && Array.isArray(e.params?.allowedValues)) {
      message = `${message} (allowed: ${e.params.allowedValues.join(", ")})`;
    }

    return {
      path: fieldPath,
      keyword: e.keyword,
      extraProperty: extraProp || null,
      message,
      params: e.params || {},
    };
  });

  const extraErrors = errors.filter((e) => e.keyword === "additionalProperties");
  const coreErrors = errors.filter((e) => e.keyword !== "additionalProperties");
  const extraFields = [...new Set(extraErrors.map((e) => e.path))];

  const missingFields = coreErrors
    .filter((e) => e.keyword === "required")
    .map((e) => e.path);
  const invalidFields = coreErrors
    .filter((e) => e.keyword !== "required")
    .map((e) => `${e.path} (${e.message})`);

  const rawSchemaObj = getRawSchema(schemaFilename);
  const fieldComparison = buildFieldComparison(rawSchemaObj, payload, extraFields);

  return {
    ok: Boolean(ok),
    coreOk: coreErrors.length === 0,
    skipped: false,
    schema: schemaFilename,
    errors,
    coreErrors,
    extraFields,
    missingFields: [...new Set(missingFields)],
    invalidFields: [...new Set(invalidFields)],
    fieldComparison,
  };
}

/**
 * Strictly resolve the exact OCPI 2.2.1 response schema for a test case.
 * - Returns null for Negative tests (4xx/error responses) and E2E flows.
 * - Always checks version_details before generic versions.
 * - Uses empty-ack envelope for PUT/PATCH/DELETE/callback endpoints (never GET schemas!).
 * - Uses single vs array response schema accurately (including Hub Client Info).
 */
function resolveSchemaRef(testCase = {}) {
  const id = String(testCase.testCaseId || "").toUpperCase();
  const cat = String(testCase.category || "");
  const mod = String(testCase.module || "").toLowerCase();
  const method = String(testCase.httpMethod || "GET").toUpperCase();
  const p = String(testCase.endpointSpec || testCase.pathPattern || "").toLowerCase();
  const ver = testCase.ocpiVersion === "2.1.1" ? "2_1_1" : "2_2_1";

  // Negative & E2E tests do not validate against a 2xx single-resource schema
  if (cat === "Negative" || testCase.itemType === "E2E" || id.startsWith("E2E-")) {
    return null;
  }

  // Versions & Version Details (version_details checked FIRST!)
  if (
    ["VER-ALL-002", "VER-ALL-003", "VER-ALL-004", "VER-ALL-007"].includes(id) ||
    p.includes("/2.2.1/") ||
    p.includes("/2.2/") ||
    p.includes("/details")
  ) {
    return `ocpi.${ver}.version_details.response.json`;
  }
  if (id === "VER-ALL-001" || id === "TRN-ALL-001" || id === "TRN-ALL-008" || id === "TRN-ALL-013") {
    return `ocpi.${ver}.versions.response.json`;
  }
  if (mod === "versions") {
    return `ocpi.${ver}.versions.response.json`;
  }

  // Transport functional GETs
  if (mod === "transport & security") {
    return "inline:ocpi.2_2_1.empty.response";
  }

  // Credentials
  if (mod === "credentials") {
    if (method === "DELETE") return "inline:ocpi.2_2_1.empty.response";
    return `ocpi.${ver}.credentials.response.json`;
  }

  // Locations
  if (mod === "locations") {
    if (method !== "GET") return "inline:ocpi.2_2_1.empty.response";
    if (p.includes("{connector_id}") || p.includes("{conn_id}")) return `ocpi.${ver}.connector.response.json`;
    if (p.includes("{evse_uid}")) return `ocpi.${ver}.evse.response.json`;
    if (p.includes("{location_id}") || p.includes("{loc_id}")) return `ocpi.${ver}.location.response.json`;
    return `ocpi.${ver}.locations.response.json`;
  }

  // Tariffs
  if (mod === "tariffs") {
    if (method !== "GET") return "inline:ocpi.2_2_1.empty.response";
    if (p.includes("{tariff_id}")) return `ocpi.${ver}.tariff.response.json`;
    return `ocpi.${ver}.tariffs.response.json`;
  }

  // Tokens
  if (mod === "tokens") {
    if (p.includes("/authorize")) return "inline:ocpi.2_2_1.tokens.authorize.response";
    if (method !== "GET") return "inline:ocpi.2_2_1.empty.response";
    if (p.includes("{uid}")) return `ocpi.${ver}.token.response.json`;
    return `ocpi.${ver}.tokens.response.json`;
  }

  // Sessions
  if (mod === "sessions") {
    if (p.includes("charging_preferences")) return "inline:ocpi.2_2_1.charging_preferences.response";
    if (method !== "GET") return "inline:ocpi.2_2_1.empty.response";
    if (p.includes("{session_id}")) return `ocpi.${ver}.session.response.json`;
    return `ocpi.${ver}.sessions.response.json`;
  }

  // CDRs
  if (mod === "cdrs") {
    if (method === "POST") return "inline:ocpi.2_2_1.empty.response";
    if (method === "GET" && (p.includes("location") || p.includes("{cdr_id}"))) {
      return `ocpi.${ver}.cdr.response.json`;
    }
    return `ocpi.${ver}.cdrs.response.json`;
  }

  // Commands
  if (mod === "commands") {
    if (p.includes("response_url") || id.startsWith("CMD-EMSP-")) {
      return "inline:ocpi.2_2_1.empty.response";
    }
    return `ocpi.${ver}.commands.response.json`;
  }

  // Charging Profiles
  if (mod === "charging profiles") {
    if (id === "CHP-SCSP-001" || id === "CHP-SCSP-002" || p.includes("response_url") && method === "POST") {
      return "inline:ocpi.2_2_1.empty.response";
    }
    return `ocpi.${ver}.chargingprofiles.response.json`;
  }

  // Hub Client Info (hubclientinfo.response.json is SINGLE object; hubclientinfos is ARRAY!)
  if (mod === "hub client info") {
    if (method !== "GET") return "inline:ocpi.2_2_1.empty.response";
    if (p.includes("{cc}")) return `ocpi.${ver}.hubclientinfo.response.json`;
    return "inline:ocpi.2_2_1.hubclientinfos.response";
  }

  return testCase.schemaRef && hasSchema(testCase.schemaRef) ? testCase.schemaRef : null;
}

function getRawSchema(schemaName) {
  if (!schemaName || typeof schemaName !== "string") return null;
  const key = schemaName.trim();
  if (INLINE_SCHEMAS[key]) return INLINE_SCHEMAS[key];
  // Strictly allow only exact filenames present in src/schemas/ocpi/ (prevents path traversal)
  if (key.includes("/") || key.includes("\\") || key.includes("..")) return null;
  if (!indexSchemaFiles().has(key)) return null;
  try {
    return JSON.parse(fs.readFileSync(path.join(SCHEMA_DIR, key), "utf8"));
  } catch {
    return null;
  }
}

module.exports = {
  INLINE_SCHEMAS,
  listSchemasForVersion,
  hasSchema,
  getRawSchema,
  validatePayloadAgainstSchema,
  resolveSchemaRef,
};
