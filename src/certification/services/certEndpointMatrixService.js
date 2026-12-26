const { buildOcpiHeaders, executeHttpRequest } = require("../engine/httpClient");
const { getDecryptedAuthForExecution } = require("./certProjectService");
const { getConfigValue } = require("./certConfigService");
const { isoNow } = require("../engine/payloadBuilder");

/**
 * Official OCPI 2.2.1 (release-2.2.1-bugfixes) Endpoint & HTTP Method Specification Matrix.
 * - level: "LEVEL_1" (mandatory core) | "LEVEL_3" (optional / extended module)
 * - methods: for each HTTP verb -> { spec: "REQ" | "OPT" | "NA", desc: string, safeProbe?: boolean }
 */
function getOcpi221SpecMatrix(sutRole = "CPO") {
  const role = String(sutRole || "CPO").toUpperCase();

  const common = [
    {
      identifier: "versions",
      label: "Versions",
      expectedRole: "COMMON",
      level: "LEVEL_1",
      methods: {
        GET: { spec: "REQ", desc: "Retrieves the list of supported OCPI versions.", safeProbe: true },
        POST: { spec: "NA", desc: "n/a (not defined by OCPI 2.2.1)" },
        PUT: { spec: "NA", desc: "n/a (not defined by OCPI 2.2.1)" },
        PATCH: { spec: "NA", desc: "n/a (not defined by OCPI 2.2.1)" },
        DELETE: { spec: "NA", desc: "n/a (not defined by OCPI 2.2.1)" },
      },
    },
    {
      identifier: "credentials",
      label: "Credentials",
      expectedRole: "ANY",
      level: "LEVEL_1",
      methods: {
        GET: { spec: "REQ", desc: "Retrieves the credentials object to access the server's platform.", safeProbe: true },
        POST: { spec: "REQ", desc: "Provides the server with a credentials object to access the client's system (i.e. register).", safeProbe: false },
        PUT: { spec: "REQ", desc: "Provides the server with an updated credentials object to access the client's system.", safeProbe: false },
        PATCH: { spec: "NA", desc: "n/a (not defined by OCPI 2.2.1)" },
        DELETE: { spec: "REQ", desc: "Informs the server that its credentials to the client's system are now invalid (i.e. unregister).", safeProbe: false },
      },
    },
  ];

  if (role === "CPO") {
    return [
      ...common,
      {
        identifier: "locations",
        label: "Locations (Sender)",
        expectedRole: "SENDER",
        level: "LEVEL_1",
        methods: {
          GET: { spec: "REQ", desc: "Fetch list of locations, or single location / EVSE / connector.", safeProbe: true, query: "?offset=0&limit=1" },
          POST: { spec: "NA", desc: "n/a" },
          PUT: { spec: "NA", desc: "n/a" },
          PATCH: { spec: "NA", desc: "n/a" },
          DELETE: { spec: "NA", desc: "n/a" },
        },
      },
      {
        identifier: "tariffs",
        label: "Tariffs (Sender)",
        expectedRole: "SENDER",
        level: "LEVEL_1",
        methods: {
          GET: { spec: "REQ", desc: "Fetch list of tariffs.", safeProbe: true, query: "?offset=0&limit=1" },
          POST: { spec: "NA", desc: "n/a" },
          PUT: { spec: "NA", desc: "n/a" },
          PATCH: { spec: "NA", desc: "n/a" },
          DELETE: { spec: "NA", desc: "n/a" },
        },
      },
      {
        identifier: "sessions",
        label: "Sessions (Sender)",
        expectedRole: "SENDER",
        level: "LEVEL_1",
        methods: {
          GET: { spec: "REQ", desc: "Fetch sessions updated since mandatory date_from.", safeProbe: true, query: `?date_from=${encodeURIComponent(isoNow(-30 * 86400000))}&offset=0&limit=1` },
          POST: { spec: "NA", desc: "n/a" },
          PUT: { spec: "OPT", desc: "Set charging preferences for an active session (/sessions/{session_id}/charging_preferences).", safeProbe: false },
          PATCH: { spec: "NA", desc: "n/a" },
          DELETE: { spec: "NA", desc: "n/a" },
        },
      },
      {
        identifier: "cdrs",
        label: "CDRs (Sender)",
        expectedRole: "SENDER",
        level: "LEVEL_1",
        methods: {
          GET: { spec: "REQ", desc: "Fetch list of Charge Detail Records (CDRs).", safeProbe: true, query: "?offset=0&limit=1" },
          POST: { spec: "NA", desc: "n/a" },
          PUT: { spec: "NA", desc: "n/a" },
          PATCH: { spec: "NA", desc: "n/a" },
          DELETE: { spec: "NA", desc: "n/a" },
        },
      },
      {
        identifier: "tokens",
        label: "Tokens (Receiver)",
        expectedRole: "RECEIVER",
        level: "LEVEL_1",
        methods: {
          GET: { spec: "REQ", desc: "Retrieve a pushed Token object (/tokens/{cc}/{pid}/{uid}).", safeProbe: true, suffix: "/IN/CRT/PROBE_NON_EXISTENT" },
          POST: { spec: "NA", desc: "n/a" },
          PUT: { spec: "REQ", desc: "Push a new or updated Token object to CPO.", safeProbe: false },
          PATCH: { spec: "REQ", desc: "Partially update a Token object (valid, whitelist, etc.).", safeProbe: false },
          DELETE: { spec: "NA", desc: "n/a" },
        },
      },
      {
        identifier: "commands",
        label: "Commands (Receiver)",
        expectedRole: "RECEIVER",
        level: "LEVEL_1",
        methods: {
          GET: { spec: "NA", desc: "n/a" },
          POST: { spec: "REQ", desc: "Invoke command (START_SESSION, STOP_SESSION; RESERVE_NOW/CANCEL_RESERVATION/UNLOCK_CONNECTOR optional).", safeProbe: false },
          PUT: { spec: "NA", desc: "n/a" },
          PATCH: { spec: "NA", desc: "n/a" },
          DELETE: { spec: "NA", desc: "n/a" },
        },
      },
      {
        identifier: "chargingprofiles",
        label: "Charging Profiles (Receiver)",
        expectedRole: "RECEIVER",
        level: "LEVEL_3",
        methods: {
          GET: { spec: "OPT", desc: "Get active charging profile for a session.", safeProbe: false },
          POST: { spec: "NA", desc: "n/a" },
          PUT: { spec: "OPT", desc: "Set or update charging profile for a session.", safeProbe: false },
          PATCH: { spec: "NA", desc: "n/a" },
          DELETE: { spec: "OPT", desc: "Clear active charging profile for a session.", safeProbe: false },
        },
      },
      {
        identifier: "hubclientinfo",
        label: "Hub Client Info (Receiver)",
        expectedRole: "RECEIVER",
        level: "LEVEL_3",
        methods: {
          GET: { spec: "OPT", desc: "Retrieve stored ClientInfo object.", safeProbe: true, suffix: "/IN/CRT" },
          POST: { spec: "NA", desc: "n/a" },
          PUT: { spec: "OPT", desc: "Receive pushed ClientInfo update from Hub.", safeProbe: false },
          PATCH: { spec: "NA", desc: "n/a" },
          DELETE: { spec: "NA", desc: "n/a" },
        },
      },
    ];
  }

  if (role === "EMSP") {
    return [
      ...common,
      {
        identifier: "locations",
        label: "Locations (Receiver)",
        expectedRole: "RECEIVER",
        level: "LEVEL_1",
        methods: {
          GET: { spec: "REQ", desc: "Retrieve a pushed Location / EVSE / Connector.", safeProbe: true, suffix: "/IN/CRT/PROBE_NON_EXISTENT" },
          POST: { spec: "NA", desc: "n/a" },
          PUT: { spec: "REQ", desc: "Push a new or full-replace Location / EVSE / Connector.", safeProbe: false },
          PATCH: { spec: "REQ", desc: "Partially update a Location / EVSE / Connector.", safeProbe: false },
          DELETE: { spec: "NA", desc: "n/a" },
        },
      },
      {
        identifier: "tariffs",
        label: "Tariffs (Receiver)",
        expectedRole: "RECEIVER",
        level: "LEVEL_1",
        methods: {
          GET: { spec: "REQ", desc: "Retrieve a pushed Tariff.", safeProbe: true, suffix: "/IN/CRT/PROBE_NON_EXISTENT" },
          POST: { spec: "NA", desc: "n/a" },
          PUT: { spec: "REQ", desc: "Push a new or updated Tariff.", safeProbe: false },
          PATCH: { spec: "NA", desc: "n/a" },
          DELETE: { spec: "REQ", desc: "Delete a previously pushed Tariff.", safeProbe: false },
        },
      },
      {
        identifier: "tokens",
        label: "Tokens (Sender)",
        expectedRole: "SENDER",
        level: "LEVEL_1",
        methods: {
          GET: { spec: "REQ", desc: "Pull list of tokens from eMSP.", safeProbe: true, query: "?offset=0&limit=1" },
          POST: { spec: "REQ", desc: "Real-time authorize (/tokens/{token_uid}/authorize).", safeProbe: false },
          PUT: { spec: "NA", desc: "n/a" },
          PATCH: { spec: "NA", desc: "n/a" },
          DELETE: { spec: "NA", desc: "n/a" },
        },
      },
      {
        identifier: "sessions",
        label: "Sessions (Receiver)",
        expectedRole: "RECEIVER",
        level: "LEVEL_1",
        methods: {
          GET: { spec: "REQ", desc: "Retrieve a pushed Session.", safeProbe: true, suffix: "/IN/CRT/PROBE_NON_EXISTENT" },
          POST: { spec: "NA", desc: "n/a" },
          PUT: { spec: "REQ", desc: "Push a new or full-replace Session.", safeProbe: false },
          PATCH: { spec: "REQ", desc: "Partially update Session metering / status.", safeProbe: false },
          DELETE: { spec: "NA", desc: "n/a" },
        },
      },
      {
        identifier: "cdrs",
        label: "CDRs (Receiver)",
        expectedRole: "RECEIVER",
        level: "LEVEL_1",
        methods: {
          GET: { spec: "REQ", desc: "Retrieve a submitted CDR via its Location URL.", safeProbe: true, suffix: "/PROBE_NON_EXISTENT" },
          POST: { spec: "REQ", desc: "Submit a new CDR (must return HTTP Location header).", safeProbe: false },
          PUT: { spec: "NA", desc: "n/a" },
          PATCH: { spec: "NA", desc: "n/a" },
          DELETE: { spec: "NA", desc: "n/a" },
        },
      },
      {
        identifier: "commands",
        label: "Commands (Sender)",
        expectedRole: "SENDER",
        level: "LEVEL_1",
        methods: {
          GET: { spec: "NA", desc: "n/a" },
          POST: { spec: "REQ", desc: "Receive async CommandResult callback at response_url.", safeProbe: false },
          PUT: { spec: "NA", desc: "n/a" },
          PATCH: { spec: "NA", desc: "n/a" },
          DELETE: { spec: "NA", desc: "n/a" },
        },
      },
      {
        identifier: "chargingprofiles",
        label: "Charging Profiles (Sender)",
        expectedRole: "SENDER",
        level: "LEVEL_3",
        methods: {
          GET: { spec: "NA", desc: "n/a" },
          POST: { spec: "OPT", desc: "Receive async ChargingProfileResult callback.", safeProbe: false },
          PUT: { spec: "OPT", desc: "Receive CPO-pushed ActiveChargingProfile.", safeProbe: false },
          PATCH: { spec: "NA", desc: "n/a" },
          DELETE: { spec: "NA", desc: "n/a" },
        },
      },
      {
        identifier: "hubclientinfo",
        label: "Hub Client Info (Receiver)",
        expectedRole: "RECEIVER",
        level: "LEVEL_3",
        methods: {
          GET: { spec: "OPT", desc: "Retrieve stored ClientInfo.", safeProbe: true, suffix: "/IN/CRT" },
          POST: { spec: "NA", desc: "n/a" },
          PUT: { spec: "OPT", desc: "Receive pushed ClientInfo update from Hub.", safeProbe: false },
          PATCH: { spec: "NA", desc: "n/a" },
          DELETE: { spec: "NA", desc: "n/a" },
        },
      },
    ];
  }

  // HUB
  return [
    ...common,
    {
      identifier: "hubclientinfo",
      label: "Hub Client Info (Sender)",
      expectedRole: "SENDER",
      level: "LEVEL_1",
      methods: {
        GET: { spec: "REQ", desc: "List connected Hub clients.", safeProbe: true, query: "?offset=0&limit=1" },
        POST: { spec: "NA", desc: "n/a" },
        PUT: { spec: "NA", desc: "n/a" },
        PATCH: { spec: "NA", desc: "n/a" },
        DELETE: { spec: "NA", desc: "n/a" },
      },
    },
  ];
}

function getAllowMethodsFromHeaders(headers = {}) {
  for (const [k, v] of Object.entries(headers || {})) {
    if (/^(allow|access-control-allow-methods)$/i.test(k) && v) {
      return String(v)
        .toUpperCase()
        .split(",")
        .map((m) => m.trim())
        .filter(Boolean);
    }
  }
  return [];
}

/**
 * Official OCPI 2.2.1 sub-endpoint path definitions per role (CPO / EMSP / HUB).
 * Covers list vs single object vs nested EVSE / connector / command endpoints.
 */
function getOcpi221SubEndpoints(sutRole = "CPO") {
  const role = String(sutRole || "CPO").toUpperCase();

  const common = [
    { id: "PRE-VER-LIST", module: "versions", level: "LEVEL_1", method: "GET", path: "/versions", label: "List supported OCPI versions", spec: "REQ", sampleProbe: "VERSIONS_LIST" },
    { id: "PRE-VER-DET", module: "versions", level: "LEVEL_1", method: "GET", path: "/{version}/details", label: "Version details & endpoints list", spec: "REQ", sampleProbe: "VERSION_DETAILS" },
    { id: "PRE-CRD-GET", module: "credentials", level: "LEVEL_1", method: "GET", path: "/credentials", label: "Get credentials object", spec: "REQ" },
    { id: "PRE-CRD-POST", module: "credentials", level: "LEVEL_1", method: "POST", path: "/credentials", label: "Register credentials (handshake)", spec: "REQ" },
    { id: "PRE-CRD-PUT", module: "credentials", level: "LEVEL_1", method: "PUT", path: "/credentials", label: "Update credentials", spec: "REQ" },
    { id: "PRE-CRD-DEL", module: "credentials", level: "LEVEL_1", method: "DELETE", path: "/credentials", label: "Unregister credentials", spec: "REQ" },
  ];

  if (role === "CPO") {
    return [
      ...common,
      // Locations (Sender) — all 4 GET levels!
      { id: "PRE-LOC-LIST", module: "locations", level: "LEVEL_1", method: "GET", path: "/locations", label: "All locations (paginated list)", spec: "REQ", sampleProbe: "LOC_LIST" },
      { id: "PRE-LOC-SINGLE", module: "locations", level: "LEVEL_1", method: "GET", path: "/locations/{location_id}", label: "Single location", spec: "REQ", sampleProbe: "LOC_SINGLE" },
      { id: "PRE-LOC-EVSE", module: "locations", level: "LEVEL_1", method: "GET", path: "/locations/{location_id}/{evse_uid}", label: "Single EVSE", spec: "REQ", sampleProbe: "LOC_EVSE" },
      { id: "PRE-LOC-CONN", module: "locations", level: "LEVEL_1", method: "GET", path: "/locations/{location_id}/{evse_uid}/{connector_id}", label: "Single connector", spec: "REQ", sampleProbe: "LOC_CONN" },
      // Tariffs (Sender)
      { id: "PRE-TAR-LIST", module: "tariffs", level: "LEVEL_1", method: "GET", path: "/tariffs", label: "All tariffs (paginated list)", spec: "REQ" },
      // Sessions (Sender)
      { id: "PRE-SES-LIST", module: "sessions", level: "LEVEL_1", method: "GET", path: "/sessions?date_from=...", label: "All sessions (mandatory date_from)", spec: "REQ" },
      { id: "PRE-SES-PREF", module: "sessions", level: "LEVEL_1", method: "PUT", path: "/sessions/{session_id}/charging_preferences", label: "Set session charging preferences", spec: "OPT" },
      // CDRs (Sender)
      { id: "PRE-CDR-LIST", module: "cdrs", level: "LEVEL_1", method: "GET", path: "/cdrs", label: "All CDRs (paginated list)", spec: "REQ" },
      // Tokens (Receiver)
      { id: "PRE-TOK-GET", module: "tokens", level: "LEVEL_1", method: "GET", path: "/tokens/{cc}/{pid}/{token_uid}", label: "Get single pushed token", spec: "REQ" },
      { id: "PRE-TOK-PUT", module: "tokens", level: "LEVEL_1", method: "PUT", path: "/tokens/{cc}/{pid}/{token_uid}", label: "Push / replace token", spec: "REQ" },
      { id: "PRE-TOK-PATCH", module: "tokens", level: "LEVEL_1", method: "PATCH", path: "/tokens/{cc}/{pid}/{token_uid}", label: "Patch token (partial update)", spec: "REQ" },
      // Commands (Receiver)
      { id: "PRE-CMD-START", module: "commands", level: "LEVEL_1", method: "POST", path: "/commands/START_SESSION", label: "Command: START_SESSION", spec: "REQ" },
      { id: "PRE-CMD-STOP", module: "commands", level: "LEVEL_1", method: "POST", path: "/commands/STOP_SESSION", label: "Command: STOP_SESSION", spec: "REQ" },
      { id: "PRE-CMD-RSV", module: "commands", level: "LEVEL_1", method: "POST", path: "/commands/RESERVE_NOW", label: "Command: RESERVE_NOW", spec: "OPT" },
      { id: "PRE-CMD-CRSV", module: "commands", level: "LEVEL_1", method: "POST", path: "/commands/CANCEL_RESERVATION", label: "Command: CANCEL_RESERVATION", spec: "OPT" },
      { id: "PRE-CMD-UNLK", module: "commands", level: "LEVEL_1", method: "POST", path: "/commands/UNLOCK_CONNECTOR", label: "Command: UNLOCK_CONNECTOR", spec: "OPT" },
      // Charging Profiles (Receiver - Level 3)
      { id: "PRE-CHP-GET", module: "chargingprofiles", level: "LEVEL_3", method: "GET", path: "/chargingprofiles/{session_id}", label: "Get active charging profile", spec: "OPT" },
      { id: "PRE-CHP-PUT", module: "chargingprofiles", level: "LEVEL_3", method: "PUT", path: "/chargingprofiles/{session_id}", label: "Set charging profile", spec: "OPT" },
      { id: "PRE-CHP-DEL", module: "chargingprofiles", level: "LEVEL_3", method: "DELETE", path: "/chargingprofiles/{session_id}", label: "Clear charging profile", spec: "OPT" },
      // Hub Client Info (Receiver - Level 3)
      { id: "PRE-HUB-GET", module: "hubclientinfo", level: "LEVEL_3", method: "GET", path: "/hubclientinfo/{cc}/{pid}", label: "Get client info", spec: "OPT" },
      { id: "PRE-HUB-PUT", module: "hubclientinfo", level: "LEVEL_3", method: "PUT", path: "/hubclientinfo/{cc}/{pid}", label: "Push client info", spec: "OPT" },
    ];
  }

  if (role === "EMSP") {
    return [
      ...common,
      // Locations (Receiver) — Location, EVSE, Connector × GET/PUT/PATCH
      { id: "PRE-LOC-GET", module: "locations", level: "LEVEL_1", method: "GET", path: "/locations/{cc}/{pid}/{location_id}", label: "Get single pushed location", spec: "REQ" },
      { id: "PRE-LOC-PUT", module: "locations", level: "LEVEL_1", method: "PUT", path: "/locations/{cc}/{pid}/{location_id}", label: "Push / replace location", spec: "REQ" },
      { id: "PRE-LOC-PATCH", module: "locations", level: "LEVEL_1", method: "PATCH", path: "/locations/{cc}/{pid}/{location_id}", label: "Patch location", spec: "REQ" },
      { id: "PRE-LOC-EVSE-GET", module: "locations", level: "LEVEL_1", method: "GET", path: "/locations/{cc}/{pid}/{location_id}/{evse_uid}", label: "Get single EVSE", spec: "REQ" },
      { id: "PRE-LOC-EVSE-PUT", module: "locations", level: "LEVEL_1", method: "PUT", path: "/locations/{cc}/{pid}/{location_id}/{evse_uid}", label: "Push / replace EVSE", spec: "REQ" },
      { id: "PRE-LOC-EVSE-PATCH", module: "locations", level: "LEVEL_1", method: "PATCH", path: "/locations/{cc}/{pid}/{location_id}/{evse_uid}", label: "Patch EVSE", spec: "REQ" },
      { id: "PRE-LOC-CONN-GET", module: "locations", level: "LEVEL_1", method: "GET", path: "/locations/{cc}/{pid}/{location_id}/{evse_uid}/{connector_id}", label: "Get single connector", spec: "REQ" },
      { id: "PRE-LOC-CONN-PUT", module: "locations", level: "LEVEL_1", method: "PUT", path: "/locations/{cc}/{pid}/{location_id}/{evse_uid}/{connector_id}", label: "Push / replace connector", spec: "REQ" },
      { id: "PRE-LOC-CONN-PATCH", module: "locations", level: "LEVEL_1", method: "PATCH", path: "/locations/{cc}/{pid}/{location_id}/{evse_uid}/{connector_id}", label: "Patch connector", spec: "REQ" },
      // Tariffs (Receiver)
      { id: "PRE-TAR-GET", module: "tariffs", level: "LEVEL_1", method: "GET", path: "/tariffs/{cc}/{pid}/{tariff_id}", label: "Get single pushed tariff", spec: "REQ" },
      { id: "PRE-TAR-PUT", module: "tariffs", level: "LEVEL_1", method: "PUT", path: "/tariffs/{cc}/{pid}/{tariff_id}", label: "Push / replace tariff", spec: "REQ" },
      { id: "PRE-TAR-DEL", module: "tariffs", level: "LEVEL_1", method: "DELETE", path: "/tariffs/{cc}/{pid}/{tariff_id}", label: "Delete tariff", spec: "REQ" },
      // Tokens (Sender)
      { id: "PRE-TOK-LIST", module: "tokens", level: "LEVEL_1", method: "GET", path: "/tokens", label: "All tokens (paginated list)", spec: "REQ" },
      { id: "PRE-TOK-AUTH", module: "tokens", level: "LEVEL_1", method: "POST", path: "/tokens/{token_uid}/authorize", label: "Real-time authorize token", spec: "REQ" },
      // Sessions (Receiver)
      { id: "PRE-SES-GET", module: "sessions", level: "LEVEL_1", method: "GET", path: "/sessions/{cc}/{pid}/{session_id}", label: "Get single pushed session", spec: "REQ" },
      { id: "PRE-SES-PUT", module: "sessions", level: "LEVEL_1", method: "PUT", path: "/sessions/{cc}/{pid}/{session_id}", label: "Push / replace session", spec: "REQ" },
      { id: "PRE-SES-PATCH", module: "sessions", level: "LEVEL_1", method: "PATCH", path: "/sessions/{cc}/{pid}/{session_id}", label: "Patch session", spec: "REQ" },
      // CDRs (Receiver)
      { id: "PRE-CDR-POST", module: "cdrs", level: "LEVEL_1", method: "POST", path: "/cdrs", label: "Submit new CDR (returns Location header)", spec: "REQ" },
      { id: "PRE-CDR-GET", module: "cdrs", level: "LEVEL_1", method: "GET", path: "/cdrs/{cdr_id}", label: "Retrieve CDR via Location URL", spec: "REQ" },
      // Commands (Sender callback)
      { id: "PRE-CMD-CB", module: "commands", level: "LEVEL_1", method: "POST", path: "{response_url}", label: "Receive async CommandResult callback", spec: "REQ" },
      // Charging Profiles (Sender - Level 3)
      { id: "PRE-CHP-CB", module: "chargingprofiles", level: "LEVEL_3", method: "POST", path: "{response_url}", label: "Receive async ChargingProfileResult", spec: "OPT" },
      { id: "PRE-CHP-PUT", module: "chargingprofiles", level: "LEVEL_3", method: "PUT", path: "/chargingprofiles/{session_id}", label: "Receive active charging profile push", spec: "OPT" },
      // Hub Client Info (Receiver - Level 3)
      { id: "PRE-HUB-GET", module: "hubclientinfo", level: "LEVEL_3", method: "GET", path: "/hubclientinfo/{cc}/{pid}", label: "Get client info", spec: "OPT" },
      { id: "PRE-HUB-PUT", module: "hubclientinfo", level: "LEVEL_3", method: "PUT", path: "/hubclientinfo/{cc}/{pid}", label: "Push client info", spec: "OPT" },
    ];
  }

  return [
    ...common,
    { id: "PRE-HUB-LIST", module: "hubclientinfo", level: "LEVEL_1", method: "GET", path: "/hubclientinfo", label: "List connected Hub clients", spec: "REQ" },
  ];
}

function inspectOcpiProbeResponse(res, { isNonExistentProbe = false } = {}) {
  if (!res || !res.ok) {
    return {
      status: "UNREACHABLE",
      httpStatus: null,
      ocpiStatus: null,
      ocpiStatusMessage: null,
      hasValidEnvelope: false,
      hasTimestamp: false,
      hasData: false,
      dataType: "none",
      dataCount: null,
      errorReason: res?.networkError || "Network / TLS error",
      bodySnippet: null,
    };
  }

  const code = res.response.httpStatus;
  const body = res.response.body;
  const isObj = Boolean(body && typeof body === "object" && !Array.isArray(body));
  const ocpiStatus = isObj && typeof body.status_code === "number" ? body.status_code : null;
  const ocpiStatusMessage = isObj && body.status_message != null ? String(body.status_message) : null;
  const hasTimestamp = isObj && typeof body.timestamp === "string" && body.timestamp.length > 0;
  const hasData = isObj && Object.prototype.hasOwnProperty.call(body, "data");
  const hasValidEnvelope = isObj && ocpiStatus !== null;
  const dataType = !hasData
    ? "missing"
    : Array.isArray(body.data)
      ? "array"
      : body.data === null
        ? "null"
        : typeof body.data;
  const dataCount = Array.isArray(body?.data) ? body.data.length : null;

  let bodySnippet = null;
  try {
    const raw = isObj ? JSON.stringify(body) : String(body ?? "");
    bodySnippet = raw.length > 600 ? raw.slice(0, 600) + "…" : raw;
  } catch {
    bodySnippet = null;
  }

  let status = "EXISTS";
  let errorReason = null;

  if (code === 405) {
    status = "METHOD_NOT_ALLOWED";
    errorReason = "HTTP 405 Method Not Allowed — endpoint does not support GET.";
  } else if (code === 401 || code === 403) {
    status = "AUTH_ERROR";
    errorReason = `HTTP ${code} authentication/authorization error${ocpiStatus !== null ? ` (OCPI ${ocpiStatus})` : ""}.`;
  } else if (code >= 500) {
    status = "SERVER_ERROR";
    errorReason = `HTTP ${code} server error${ocpiStatus !== null ? ` (OCPI ${ocpiStatus}${ocpiStatusMessage ? `: ${ocpiStatusMessage}` : ""})` : ""}.`;
  } else if (code === 404) {
    if (isNonExistentProbe) {
      if (hasValidEnvelope) {
        status = "EXISTS_NOT_FOUND_OK";
      } else {
        status = "NOT_FOUND_NO_ENVELOPE";
        errorReason = "HTTP 404 returned without an OCPI JSON envelope (could be gateway/route 404 rather than OCPI handler).";
      }
    } else {
      status = "NOT_FOUND";
      errorReason = `HTTP 404 Not Found on base endpoint${ocpiStatus !== null ? ` (OCPI ${ocpiStatus})` : ""}.`;
    }
  } else if (code >= 200 && code < 300) {
    if (!hasValidEnvelope) {
      status = "HTTP_200_INVALID_ENVELOPE";
      errorReason = `HTTP ${code} returned without a valid OCPI JSON envelope (missing numeric status_code).`;
    } else if (isNonExistentProbe) {
      // Non-existent lookup returning 200 + 1000 is suspicious (or returning 200 + 2003/2004 is valid OCPI error-in-200)
      if (ocpiStatus === 2003 || ocpiStatus === 2004 || ocpiStatus === 2000) {
        status = "HTTP_200_OCPI_ERROR";
        errorReason = `HTTP ${code} returned OCPI ${ocpiStatus}${ocpiStatusMessage ? ` (${ocpiStatusMessage})` : ""} for non-existent object probe.`;
      } else if (ocpiStatus !== 1000) {
        status = "HTTP_200_OCPI_ERROR";
        errorReason = `HTTP ${code} returned OCPI error status_code ${ocpiStatus}${ocpiStatusMessage ? `: ${ocpiStatusMessage}` : ""}.`;
      } else {
        status = "EXISTS";
      }
    } else if (ocpiStatus !== 1000) {
      status = "HTTP_200_OCPI_ERROR";
      errorReason = `HTTP ${code} OK masked an OCPI error: status_code ${ocpiStatus}${ocpiStatusMessage ? ` — "${ocpiStatusMessage}"` : ""}.`;
    } else if (!hasTimestamp) {
      status = "HTTP_200_MISSING_TIMESTAMP";
      errorReason = "HTTP 200 with status_code 1000, but mandatory OCPI envelope field 'timestamp' is missing.";
    } else if (!hasData) {
      status = "HTTP_200_MISSING_DATA";
      errorReason = "HTTP 200 with status_code 1000, but 'data' field is missing from OCPI envelope.";
    } else {
      status = "EXISTS";
    }
  } else {
    status = "UNEXPECTED_HTTP";
    errorReason = `Unexpected HTTP ${code}${ocpiStatus !== null ? ` (OCPI ${ocpiStatus}${ocpiStatusMessage ? `: ${ocpiStatusMessage}` : ""})` : ""}.`;
  }

  return {
    status,
    httpStatus: code,
    ocpiStatus,
    ocpiStatusMessage,
    hasValidEnvelope,
    hasTimestamp,
    hasData,
    dataType,
    dataCount,
    errorReason,
    bodySnippet,
  };
}

const MODULE_NAME_TO_IDENTIFIER = {
  Versions: "versions",
  Credentials: "credentials",
  Locations: "locations",
  Tariffs: "tariffs",
  Tokens: "tokens",
  Sessions: "sessions",
  CDRs: "cdrs",
  Commands: "commands",
  "Charging Profiles": "chargingprofiles",
  "Hub Client Info": "hubclientinfo",
};

const HTTP_VERBS = ["GET", "POST", "PUT", "PATCH", "DELETE"];

function testCaseMatchesEndpoint(tc, moduleIdentifier, method = "ALL") {
  const tcModId = MODULE_NAME_TO_IDENTIFIER[tc?.module];
  if (!tcModId || tcModId !== String(moduleIdentifier || "").toLowerCase()) return false;
  const verb = String(method || "ALL").toUpperCase();
  if (verb === "ALL") return true;
  if (String(tc?.httpMethod || "").toUpperCase() === verb) return true;
  const spec = String(tc?.endpointSpec || "");
  return new RegExp(`\\b${verb}\\b`, "i").test(spec);
}

function findImpactedTestCases(testCases = [], moduleIdentifier, method = "ALL") {
  return (Array.isArray(testCases) ? testCases : []).filter((tc) =>
    testCaseMatchesEndpoint(tc, moduleIdentifier, method)
  );
}

/**
 * Computes non-destructive endpoint impact metadata for a single test case
 * based on project.lastEndpointMatrix (overrides + discovered/probed status).
 * Does NOT modify the 161-case catalogue.
 */
function computeTestCaseEndpointImpact(tc, endpointMatrix) {
  if (!endpointMatrix) return null;
  const tcModId = MODULE_NAME_TO_IDENTIFIER[tc?.module];
  if (!tcModId) return null;

  const overrides = endpointMatrix.overrides || {};
  const tcVerb = String(tc?.httpMethod || "").toUpperCase();
  const isVerb = HTTP_VERBS.includes(tcVerb);

  // 1) Explicit engineer override: module-level NOT_AVAILABLE first
  const modOv = overrides[`${tcModId}.ALL`];
  if (modOv?.state === "NOT_AVAILABLE") {
    return {
      state: "NOT_AVAILABLE",
      source: "OVERRIDE",
      key: `${tcModId}.ALL`,
      module: tcModId,
      method: "ALL",
      reason: modOv.note || `${tc.module} module marked Not Available by engineer`,
    };
  }

  // 2) Method-level explicit override
  const candidateVerbs = isVerb
    ? [tcVerb]
    : HTTP_VERBS.filter((v) => new RegExp(`\\b${v}\\b`, "i").test(String(tc?.endpointSpec || "")));

  for (const v of candidateVerbs) {
    const ov = overrides[`${tcModId}.${v}`];
    if (ov?.state === "NOT_AVAILABLE") {
      return {
        state: "NOT_AVAILABLE",
        source: "OVERRIDE",
        key: `${tcModId}.${v}`,
        module: tcModId,
        method: v,
        reason: ov.note || `${tc.module} ${v} marked Not Available by engineer`,
      };
    }
  }

  const modEntry = (endpointMatrix.modules || []).find((m) => m.identifier === tcModId);

  // 3) Must-Have gap check (engineer explicitly required e.g. tokens.PATCH)
  for (const v of candidateVerbs) {
    const ov = overrides[`${tcModId}.${v}`];
    const mRes = modEntry?.methods?.[v];
    const isConfirmedWorking =
      mRes && ["EXISTS", "EXISTS_ALLOW_HEADER", "EXISTS_NOT_FOUND_OK"].includes(mRes.status);
    if (ov?.state === "MUST_HAVE" && !isConfirmedWorking) {
      return {
        state: "MUST_HAVE_MISSING",
        source: "OVERRIDE",
        key: `${tcModId}.${v}`,
        module: tcModId,
        method: v,
        reason: ov.note || `${tc.module} ${v} is marked Must Have (${mRes?.status || "not confirmed yet"})`,
      };
    }
  }
  if (modOv?.state === "MUST_HAVE" && (!modEntry || !modEntry.advertised)) {
    return {
      state: "MUST_HAVE_MISSING",
      source: "OVERRIDE",
      key: `${tcModId}.ALL`,
      module: tcModId,
      method: "ALL",
      reason: modOv.note || `${tc.module} module is marked Must Have but not advertised`,
    };
  }

  // 4) Discovered matrix gaps (non-destructive info badges)
  if (modEntry && !modEntry.advertised) {
    return {
      state: "NOT_AVAILABLE",
      source: "DISCOVERED",
      key: `${tcModId}.ALL`,
      module: tcModId,
      method: "ALL",
      reason: `${tc.module} is not advertised in partner version_details`,
    };
  }
  for (const v of candidateVerbs) {
    const mRes = modEntry?.methods?.[v];
    if (mRes?.status === "HTTP_200_OCPI_ERROR") {
      return {
        state: "HTTP_200_ERROR",
        source: "PROBED",
        key: `${tcModId}.${v}`,
        module: tcModId,
        method: v,
        reason: mRes.errorReason || `HTTP 200 returned OCPI error ${mRes.ocpiStatus}`,
      };
    }
    if (mRes?.status === "METHOD_NOT_ALLOWED" || mRes?.status === "NOT_FOUND") {
      return {
        state: "NOT_AVAILABLE",
        source: "PROBED",
        key: `${tcModId}.${v}`,
        module: tcModId,
        method: v,
        reason: mRes.errorReason || `${tc.module} ${v} returned HTTP ${mRes.httpStatus}`,
      };
    }
  }

  return null;
}

/**
 * Check OCPI 2.2.1 endpoint & HTTP method availability by calling:
 * 1) GET /versions -> exact version_details URL
 * 2) GET <version_details URL> -> exact endpoints[] list
 * 3) Optional safe non-destructive GET/OPTIONS probes (NEVER executes real DELETE/POST/PUT mutations!)
 * 4) Generates a separate Level 1 Pre-Check Checklist that explicitly catches HTTP 200 responses carrying OCPI errors.
 * 5) Preserves engineer overrides (e.g. MUST_HAVE / NOT_AVAILABLE) and checklist review sign-offs across re-runs.
 */
async function checkEndpointMatrix(projectDoc, { runProbes = true } = {}) {
  const settings = (await getConfigValue("platform_settings", {})) || {};
  const timeoutMs = Math.min(Number(settings.defaultTimeoutMs) || 15000, 12000);
  const auth = getDecryptedAuthForExecution(projectDoc);
  const versionsUrl = projectDoc.ocpiConfig.versionsUrl;
  const targetVersion = String(projectDoc.ocpiConfig.version || "2.2.1");
  const role = String(projectDoc.ocpiConfig.role || "CPO").toUpperCase();

  const headers = buildOcpiHeaders({
    token: auth.activeToken,
    authScheme: auth.authScheme,
    tokenHeaderEncoding: auth.tokenHeaderEncoding,
    customHeaderName: auth.customHeaderName,
    customHeaderValue: auth.customHeaderValue,
  });

  // Preserve previous manual review status & explicit MUST_HAVE / NOT_AVAILABLE overrides across re-checks
  const prevOverrides = { ...(projectDoc.lastEndpointMatrix?.overrides || {}) };
  const prevChecklistMap = new Map();
  for (const prev of projectDoc.lastEndpointMatrix?.checklist || []) {
    if (prev?.id && prev?.reviewStatus && prev.reviewStatus !== "PENDING") {
      prevChecklistMap.set(prev.id, {
        reviewStatus: prev.reviewStatus,
        reviewedBy: prev.reviewedBy || "",
        reviewedAt: prev.reviewedAt || null,
        reviewNotes: prev.reviewNotes || "",
      });
    }
  }

  // Step 1: Discover version_details URL from GET /versions
  let detailUrl = "";
  const verRes = await executeHttpRequest({ method: "GET", url: versionsUrl, headers, timeoutMs });
  if (verRes.ok && verRes.response.httpStatus === 200 && Array.isArray(verRes.response.body?.data)) {
    const matched = verRes.response.body.data.find((v) => String(v?.version) === targetVersion && v?.url);
    if (matched?.url) {
      detailUrl = matched.url;
      projectDoc.ocpiConfig.discoveredVersionDetailsUrl = matched.url;
    }
  }

  // Step 2: Discover endpoints[] from exact version_details URL
  let discovered = [];
  let detRes = null;
  if (detailUrl) {
    detRes = await executeHttpRequest({ method: "GET", url: detailUrl, headers, timeoutMs });
    if (detRes.ok && detRes.response.httpStatus === 200 && Array.isArray(detRes.response.body?.data?.endpoints)) {
      discovered = detRes.response.body.data.endpoints
        .filter((e) => e?.identifier && e?.role && e?.url)
        .map((e) => ({
          identifier: String(e.identifier),
          role: String(e.role),
          url: String(e.url),
        }));
      if (discovered.length) {
        projectDoc.ocpiConfig.discoveredEndpoints = discovered;
        const credEp = discovered.find((e) => e.identifier.toLowerCase() === "credentials");
        if (credEp?.url) projectDoc.ocpiConfig.credentialsUrl = credEp.url;
      }
    }
  }

  const specModules = getOcpi221SpecMatrix(role);
  const results = [];
  const checklist = [];
  let level1Required = 0;
  let level1Available = 0;
  let level1Missing = 0;
  let http200WithOcpiError = 0;
  let invalidEnvelopeCount = 0;

  const pushCheck = (item) => {
    const prev = prevChecklistMap.get(item.id);
    checklist.push({
      ...item,
      reviewStatus: prev?.reviewStatus || "PENDING",
      reviewedBy: prev?.reviewedBy || "",
      reviewedAt: prev?.reviewedAt || null,
      reviewNotes: prev?.reviewNotes || "",
    });
  };

  // Pre-check item for version_details discovery itself
  if (detailUrl) {
    const detProbe = inspectOcpiProbeResponse(detRes);
    const detOk = detProbe.status === "EXISTS";
    if (detProbe.status === "HTTP_200_OCPI_ERROR") http200WithOcpiError += 1;
    if (detProbe.status === "HTTP_200_INVALID_ENVELOPE") invalidEnvelopeCount += 1;
    pushCheck({
      id: "PRE-VER-DETAILS",
      module: "versions",
      level: "LEVEL_1",
      category: "HTTP_200_BODY",
      method: "GET",
      title: `Version Details (${targetVersion}) returns HTTP 200 & OCPI 1000`,
      status: detOk ? "PASS" : "FAIL",
      expected: "HTTP 200 with valid OCPI envelope, status_code=1000, and data.endpoints[]",
      actual: `HTTP ${detProbe.httpStatus ?? "ERR"} / OCPI ${detProbe.ocpiStatus ?? "—"}${detProbe.ocpiStatusMessage ? ` (${detProbe.ocpiStatusMessage})` : ""}`,
      detail: detOk
        ? `Valid version_details envelope returned with ${discovered.length} endpoint(s).`
        : detProbe.errorReason || "Failed to retrieve valid version_details payload.",
      probeUrl: detailUrl,
      bodySnippet: detProbe.bodySnippet,
    });
  } else {
    pushCheck({
      id: "PRE-VER-DETAILS",
      module: "versions",
      level: "LEVEL_1",
      category: "ENDPOINT_DISCOVERY",
      method: "GET",
      title: `Version Details URL discovered for OCPI ${targetVersion}`,
      status: "FAIL",
      expected: `GET /versions must list version "${targetVersion}" with a valid url`,
      actual: `HTTP ${verRes.ok ? verRes.response.httpStatus : "ERR"} — matching "${targetVersion}" url not found`,
      detail: "Cannot discover module endpoints without a matching version_details URL from /versions.",
      probeUrl: versionsUrl,
      bodySnippet: null,
    });
  }

  let locListProbe = null;
  let locListRawBody = null;

  for (const mod of specModules) {
    let epUrl = "";
    let advertised = false;
    let advertisedRole = null;
    const modCode = mod.identifier.slice(0, 3).toUpperCase();

    if (mod.identifier === "versions") {
      epUrl = versionsUrl;
      advertised = verRes.ok && verRes.response.httpStatus < 500;
      advertisedRole = "COMMON";
    } else {
      const match =
        mod.expectedRole === "ANY"
          ? discovered.find((e) => e.identifier.toLowerCase() === mod.identifier)
          : discovered.find(
              (e) =>
                e.identifier.toLowerCase() === mod.identifier &&
                e.role.toUpperCase() === mod.expectedRole
            ) || discovered.find((e) => e.identifier.toLowerCase() === mod.identifier);
      if (match) {
        advertised = true;
        epUrl = match.url;
        advertisedRole = match.role;
      }
    }

    const roleMatch =
      !advertised
        ? false
        : mod.expectedRole === "COMMON" ||
          mod.expectedRole === "ANY" ||
          advertisedRole === mod.expectedRole;

    if (mod.level === "LEVEL_1") {
      level1Required += 1;
      if (advertised && roleMatch) {
        level1Available += 1;
      } else {
        level1Missing += 1;
      }
    }

    // Checklist: Module Discovery & Role Match
    if (mod.identifier !== "versions") {
      pushCheck({
        id: `PRE-${modCode}-DISC`,
        module: mod.identifier,
        level: mod.level,
        category: advertised && !roleMatch ? "ROLE_MATCH" : "ENDPOINT_DISCOVERY",
        method: "DISCOVER",
        title: `${mod.label} advertised in version_details${mod.expectedRole !== "ANY" ? ` as ${mod.expectedRole}` : ""}`,
        status: advertised ? (roleMatch ? "PASS" : "FAIL") : (mod.level === "LEVEL_1" ? "FAIL" : "INFO"),
        expected: `${mod.identifier} (${mod.expectedRole}) — ${mod.level === "LEVEL_1" ? "Mandatory (Level 1)" : "Optional (Level 3)"}`,
        actual: advertised ? `${mod.identifier} (${advertisedRole}) -> ${epUrl}` : "Not advertised in version_details",
        detail: advertised
          ? (roleMatch
            ? `Advertised with expected role ${advertisedRole}.`
            : `Role mismatch: advertised as ${advertisedRole}, expected ${mod.expectedRole} for ${role}.`)
          : (mod.level === "LEVEL_1"
            ? `Missing mandatory Level 1 module for ${role}.`
            : `Optional Level 3 module not implemented / not advertised.`),
        probeUrl: detailUrl || versionsUrl,
        bodySnippet: null,
      });
    }

    // Optional OPTIONS probe to read Allow header if endpoint exists
    let allowedFromOptions = [];
    if (runProbes && advertised && epUrl && mod.identifier !== "versions") {
      const optRes = await executeHttpRequest({
        method: "OPTIONS",
        url: epUrl,
        headers,
        timeoutMs: Math.min(timeoutMs, 6000),
      });
      if (optRes.ok) {
        allowedFromOptions = getAllowMethodsFromHeaders(optRes.response.rawHeaders);
      }
    }

    // Check each HTTP method (GET, POST, PUT, PATCH, DELETE)
    const methodResults = {};
    for (const verb of ["GET", "POST", "PUT", "PATCH", "DELETE"]) {
      const meta = mod.methods[verb];
      if (!meta || meta.spec === "NA") {
        methodResults[verb] = {
          spec: "NA",
          status: "NA",
          httpStatus: null,
          ocpiStatus: null,
          ocpiStatusMessage: null,
          desc: meta?.desc || "n/a",
        };
        continue;
      }

      if (!advertised) {
        methodResults[verb] = {
          spec: meta.spec,
          status: "MISSING_IN_DETAILS",
          httpStatus: null,
          ocpiStatus: null,
          ocpiStatusMessage: null,
          desc: meta.desc,
        };
        continue;
      }

      if (!runProbes) {
        methodResults[verb] = {
          spec: meta.spec,
          status: "ADVERTISED_NOT_PROBED",
          httpStatus: null,
          ocpiStatus: null,
          ocpiStatusMessage: null,
          desc: meta.desc,
        };
        if (meta.spec === "REQ") {
          pushCheck({
            id: `PRE-${modCode}-${verb}`,
            module: mod.identifier,
            level: mod.level,
            category: "HTTP_METHOD",
            method: verb,
            title: `${mod.label} ${verb} (probe skipped)`,
            status: "SKIP",
            expected: meta.desc,
            actual: "Not probed (safe probes unchecked)",
            detail: "Re-run with 'Safe GET/OPTIONS probes' enabled to inspect HTTP & OCPI body status.",
            probeUrl: epUrl,
            bodySnippet: null,
          });
        }
        continue;
      }

      if (meta.safeProbe && verb === "GET") {
        const cleanUrl = epUrl.replace(/\/+$/, "");
        const isNonExistentProbe = Boolean(meta.suffix);
        const probeUrl =
          mod.identifier === "versions"
            ? epUrl
            : `${cleanUrl}${meta.suffix || ""}${meta.query || ""}`;
        const gRes =
          mod.identifier === "versions"
            ? verRes
            : await executeHttpRequest({
                method: "GET",
                url: probeUrl,
                headers,
                timeoutMs: Math.min(timeoutMs, 8000),
              });
        const probe = inspectOcpiProbeResponse(gRes, { isNonExistentProbe });

        if (probe.status === "HTTP_200_OCPI_ERROR") http200WithOcpiError += 1;
        if (probe.status === "HTTP_200_INVALID_ENVELOPE") invalidEnvelopeCount += 1;

        if (mod.identifier === "locations" && role === "CPO") {
          locListProbe = { ...probe, probeUrl };
          locListRawBody = gRes?.ok ? gRes.response.body : null;
        }

        methodResults[verb] = {
          spec: meta.spec,
          status: probe.status,
          httpStatus: probe.httpStatus,
          ocpiStatus: probe.ocpiStatus,
          ocpiStatusMessage: probe.ocpiStatusMessage,
          hasValidEnvelope: probe.hasValidEnvelope,
          hasTimestamp: probe.hasTimestamp,
          dataType: probe.dataType,
          dataCount: probe.dataCount,
          errorReason: probe.errorReason,
          probeUrl,
          bodySnippet: probe.bodySnippet,
          desc: probe.errorReason ? `${meta.desc} — ${probe.errorReason}` : meta.desc,
        };

        // Checklist: GET HTTP status + OCPI body validation (catches HTTP 200 masking errors!)
        const chkStatus =
          probe.status === "EXISTS" || probe.status === "EXISTS_NOT_FOUND_OK"
            ? "PASS"
            : probe.status === "HTTP_200_MISSING_TIMESTAMP" ||
                probe.status === "NOT_FOUND_NO_ENVELOPE" ||
                (isNonExistentProbe && probe.status === "HTTP_200_OCPI_ERROR" && [2000, 2003, 2004].includes(probe.ocpiStatus))
              ? "WARN"
              : "FAIL";

        pushCheck({
          id: `PRE-${modCode}-GET-BODY`,
          module: mod.identifier,
          level: mod.level,
          category: isNonExistentProbe ? "PROBE_404_CHECK" : "HTTP_200_BODY",
          method: "GET",
          title: isNonExistentProbe
            ? `${mod.label} GET unknown ID returns valid OCPI 404 / error`
            : `${mod.label} GET returns HTTP 200 without hidden OCPI error`,
          status: chkStatus,
          expected: isNonExistentProbe
            ? "HTTP 404 (or OCPI 2003/2004) with valid OCPI JSON envelope"
            : "HTTP 200 with valid OCPI JSON envelope, status_code=1000, timestamp & data",
          actual:
            probe.httpStatus === null
              ? "Unreachable"
              : `HTTP ${probe.httpStatus} / OCPI ${probe.ocpiStatus ?? "missing"}${probe.ocpiStatusMessage ? ` (${probe.ocpiStatusMessage})` : ""}${probe.dataCount !== null ? ` · data[${probe.dataCount}]` : ""}`,
          detail:
            probe.errorReason ||
            (probe.status === "EXISTS_NOT_FOUND_OK"
              ? "Endpoint exists and returned a valid OCPI error envelope for unknown resource."
              : `HTTP 200 confirmed with OCPI status_code=1000, timestamp present, data type=${probe.dataType}${probe.dataCount !== null ? ` (${probe.dataCount} item(s))` : ""}.`),
          probeUrl,
          bodySnippet: probe.bodySnippet,
        });
      } else if (allowedFromOptions.includes(verb)) {
        methodResults[verb] = {
          spec: meta.spec,
          status: "EXISTS_ALLOW_HEADER",
          httpStatus: null,
          ocpiStatus: null,
          ocpiStatusMessage: null,
          desc: `${meta.desc} (confirmed in OPTIONS Allow header; payload & OCPI status verified in test cases)`,
        };
        pushCheck({
          id: `PRE-${modCode}-${verb}`,
          module: mod.identifier,
          level: mod.level,
          category: "HTTP_METHOD",
          method: verb,
          title: `${mod.label} ${verb} advertised via OPTIONS Allow header`,
          status: "PASS",
          expected: `${verb} allowed — ${meta.desc}`,
          actual: `Listed in Allow / Access-Control-Allow-Methods (${allowedFromOptions.join(", ")})`,
          detail: "Write probe skipped to avoid mutating live data. Verify actual OCPI 1000 / error handling inside the Test Cases tab.",
          probeUrl: epUrl,
          bodySnippet: null,
        });
      } else {
        methodResults[verb] = {
          spec: meta.spec,
          status: "ADVERTISED_NOT_PROBED",
          httpStatus: null,
          ocpiStatus: null,
          ocpiStatusMessage: null,
          desc: `${meta.desc} (skipped destructive write probe — verified via test suite)`,
        };
        pushCheck({
          id: `PRE-${modCode}-${verb}`,
          module: mod.identifier,
          level: mod.level,
          category: "HTTP_METHOD",
          method: verb,
          title: `${mod.label} ${verb} (write probe skipped — test in suite)`,
          status: "SKIP",
          expected: meta.desc,
          actual: "OPTIONS did not advertise this verb (not destructively probed)",
          detail: `Non-destructive safety mode skipped real ${verb} request. Confirm endpoint behavior & HTTP 200 error handling in the Test Cases tab.`,
          probeUrl: epUrl,
          bodySnippet: null,
        });
      }
    }

    results.push({
      identifier: mod.identifier,
      label: mod.label,
      level: mod.level,
      expectedRole: mod.expectedRole,
      advertised,
      advertisedRole,
      roleMatch,
      url: epUrl || null,
      allowHeader: allowedFromOptions,
      methods: methodResults,
    });
  }

  let checklistPass = checklist.filter((c) => c.status === "PASS").length;
  let checklistFail = checklist.filter((c) => c.status === "FAIL").length;
  let checklistWarn = checklist.filter((c) => c.status === "WARN").length;
  let checklistSkip = checklist.filter((c) => c.status === "SKIP" || c.status === "INFO").length;

  // Step 4: Build Sub-Endpoint Path Matrix (and live-probe CPO Locations sub-endpoints: single location / EVSE / connector!)
  const subDefs = getOcpi221SubEndpoints(role);
  const subEndpoints = [];
  const sampleLoc =
    role === "CPO" && Array.isArray(locListRawBody?.data) && locListRawBody.data.length > 0
      ? locListRawBody.data[0]
      : null;
  const sampleLocId = sampleLoc?.id ? String(sampleLoc.id) : null;
  const sampleEvse = Array.isArray(sampleLoc?.evses) && sampleLoc.evses.length > 0 ? sampleLoc.evses[0] : null;
  const sampleEvseUid = sampleEvse?.uid ? String(sampleEvse.uid) : null;
  const sampleConn =
    Array.isArray(sampleEvse?.connectors) && sampleEvse.connectors.length > 0 ? sampleEvse.connectors[0] : null;
  const sampleConnId = sampleConn?.id ? String(sampleConn.id) : null;

  const locMod = results.find((r) => r.identifier === "locations");
  const locBaseUrl = locMod?.url ? locMod.url.replace(/\/+$/, "") : "";

  for (const sd of subDefs) {
    const modEntry = results.find((r) => r.identifier === sd.module);
    const advertised = Boolean(modEntry?.advertised);
    const entry = {
      id: sd.id,
      module: sd.module,
      level: sd.level,
      method: sd.method,
      path: sd.path,
      label: sd.label,
      spec: sd.spec,
      advertised,
      status: !advertised ? "MISSING_IN_DETAILS" : "NOT_PROBED",
      httpStatus: null,
      ocpiStatus: null,
      ocpiStatusMessage: null,
      probeUrl: null,
      note: !advertised ? `Module "${sd.module}" not advertised in version_details.` : "Safe mode: not destructively probed (verify in Test Cases tab).",
      bodySnippet: null,
    };

    if (advertised && runProbes) {
      if (sd.sampleProbe === "VERSIONS_LIST") {
        const p = inspectOcpiProbeResponse(verRes);
        Object.assign(entry, { status: p.status, httpStatus: p.httpStatus, ocpiStatus: p.ocpiStatus, ocpiStatusMessage: p.ocpiStatusMessage, probeUrl: versionsUrl, note: p.errorReason || "Versions list valid.", bodySnippet: p.bodySnippet });
      } else if (sd.sampleProbe === "VERSION_DETAILS") {
        const p = detailUrl ? inspectOcpiProbeResponse(detRes) : null;
        if (p) Object.assign(entry, { status: p.status, httpStatus: p.httpStatus, ocpiStatus: p.ocpiStatus, ocpiStatusMessage: p.ocpiStatusMessage, probeUrl: detailUrl, note: p.errorReason || `Version details valid (${discovered.length} endpoint(s)).`, bodySnippet: p.bodySnippet });
        else Object.assign(entry, { status: "MISSING_IN_DETAILS", note: "No matching version_details URL found." });
      } else if (sd.sampleProbe === "LOC_LIST" && locListProbe) {
        Object.assign(entry, { status: locListProbe.status, httpStatus: locListProbe.httpStatus, ocpiStatus: locListProbe.ocpiStatus, ocpiStatusMessage: locListProbe.ocpiStatusMessage, probeUrl: locListProbe.probeUrl, note: locListProbe.errorReason || `Returned ${locListProbe.dataCount ?? 0} location(s).`, bodySnippet: locListProbe.bodySnippet });
      } else if (["LOC_SINGLE", "LOC_EVSE", "LOC_CONN"].includes(sd.sampleProbe)) {
        let targetUrl = null;
        let skipMsg = null;
        if (!locBaseUrl) skipMsg = "Locations endpoint URL missing.";
        else if (sd.sampleProbe === "LOC_SINGLE") {
          if (sampleLocId) targetUrl = `${locBaseUrl}/${encodeURIComponent(sampleLocId)}`;
          else skipMsg = "GET /locations returned no location object to probe single location.";
        } else if (sd.sampleProbe === "LOC_EVSE") {
          if (sampleLocId && sampleEvseUid) targetUrl = `${locBaseUrl}/${encodeURIComponent(sampleLocId)}/${encodeURIComponent(sampleEvseUid)}`;
          else skipMsg = "First location returned no EVSE uid to probe single EVSE.";
        } else if (sd.sampleProbe === "LOC_CONN") {
          if (sampleLocId && sampleEvseUid && sampleConnId) targetUrl = `${locBaseUrl}/${encodeURIComponent(sampleLocId)}/${encodeURIComponent(sampleEvseUid)}/${encodeURIComponent(sampleConnId)}`;
          else skipMsg = "First EVSE returned no connector id to probe single connector.";
        }

        if (targetUrl) {
          const sRes = await executeHttpRequest({ method: "GET", url: targetUrl, headers, timeoutMs: Math.min(timeoutMs, 8000) });
          const p = inspectOcpiProbeResponse(sRes);
          if (p.status === "HTTP_200_OCPI_ERROR") http200WithOcpiError += 1;
          if (p.status === "HTTP_200_INVALID_ENVELOPE") invalidEnvelopeCount += 1;
          Object.assign(entry, {
            status: p.status,
            httpStatus: p.httpStatus,
            ocpiStatus: p.ocpiStatus,
            ocpiStatusMessage: p.ocpiStatusMessage,
            probeUrl: targetUrl,
            note: p.errorReason || `HTTP 200 confirmed with OCPI status_code=1000 (${sd.label}).`,
            bodySnippet: p.bodySnippet,
          });
          // Also push directly to checklist so single location / EVSE / connector show up in Pre-Check Checklist!
          const chkSt = p.status === "EXISTS" ? "PASS" : p.status === "HTTP_200_MISSING_TIMESTAMP" ? "WARN" : "FAIL";
          pushCheck({
            id: sd.id,
            module: sd.module,
            level: sd.level,
            category: "HTTP_200_BODY",
            method: "GET",
            title: `Locations: ${sd.label} (${sd.path})`,
            status: chkSt,
            expected: "HTTP 200 with valid OCPI envelope, status_code=1000, timestamp & data",
            actual: p.httpStatus === null ? "Unreachable" : `HTTP ${p.httpStatus} / OCPI ${p.ocpiStatus ?? "missing"}${p.ocpiStatusMessage ? ` (${p.ocpiStatusMessage})` : ""}`,
            detail: p.errorReason || `Live-probed successfully using real IDs from GET /locations.`,
            probeUrl: targetUrl,
            bodySnippet: p.bodySnippet,
          });
        } else {
          entry.status = "SKIP_NO_SAMPLE";
          entry.note = skipMsg;
          pushCheck({
            id: sd.id,
            module: sd.module,
            level: sd.level,
            category: "HTTP_200_BODY",
            method: "GET",
            title: `Locations: ${sd.label} (${sd.path})`,
            status: "SKIP",
            expected: "HTTP 200 with valid OCPI envelope & status_code=1000",
            actual: "Skipped (no live sample ID)",
            detail: skipMsg,
            probeUrl: locBaseUrl || versionsUrl,
            bodySnippet: null,
          });
        }
      } else if (modEntry?.methods?.[sd.method]?.status === "EXISTS_ALLOW_HEADER") {
        entry.status = "EXISTS_ALLOW_HEADER";
        entry.note = `Confirmed in OPTIONS Allow header on ${sd.module} endpoint.`;
      } else if (sd.method === "GET" && modEntry?.methods?.GET?.httpStatus !== null && !["LOC_LIST"].includes(sd.sampleProbe || "")) {
        const gm = modEntry.methods.GET;
        Object.assign(entry, {
          status: gm.status,
          httpStatus: gm.httpStatus,
          ocpiStatus: gm.ocpiStatus,
          ocpiStatusMessage: gm.ocpiStatusMessage,
          probeUrl: gm.probeUrl || null,
          note: gm.errorReason || gm.desc || "",
          bodySnippet: gm.bodySnippet || null,
        });
      }
    }

    subEndpoints.push(entry);
  }

  // Recompute checklist summary after appending live-probed sub-endpoint checks
  checklistPass = checklist.filter((c) => c.status === "PASS").length;
  checklistFail = checklist.filter((c) => c.status === "FAIL").length;
  checklistWarn = checklist.filter((c) => c.status === "WARN").length;
  checklistSkip = checklist.filter((c) => c.status === "SKIP" || c.status === "INFO").length;

  const mustHaveGaps = Object.entries(prevOverrides).filter(([key, ov]) => {
    if (ov?.state !== "MUST_HAVE") return false;
    const [modId, verb] = key.split(".");
    const modEntry = results.find((r) => r.identifier === modId);
    if (!modEntry) return true;
    if (verb === "ALL") return !modEntry.advertised;
    const mRes = modEntry.methods?.[verb];
    return !mRes || !["EXISTS", "EXISTS_ALLOW_HEADER", "EXISTS_NOT_FOUND_OK"].includes(mRes.status);
  }).length;
  const markedNotAvailable = Object.values(prevOverrides).filter((ov) => ov?.state === "NOT_AVAILABLE").length;

  const matrix = {
    checkedAt: new Date(),
    role,
    version: targetVersion,
    versionDetailsUrl: detailUrl || null,
    probesExecuted: Boolean(runProbes),
    summary: {
      level1Required,
      level1Available,
      level1Missing,
      totalModules: results.length,
      advertisedCount: results.filter((r) => r.advertised).length,
      http200WithOcpiError,
      invalidEnvelopeCount,
      mustHaveGaps,
      markedNotAvailable,
      checklistTotal: checklist.length,
      checklistPass,
      checklistFail,
      checklistWarn,
      checklistSkip,
    },
    overrides: prevOverrides,
    modules: results,
    subEndpoints,
    checklist,
  };

  projectDoc.lastEndpointMatrix = matrix;
  projectDoc.markModified("lastEndpointMatrix");
  await projectDoc.save();
  return matrix;
}

/**
 * Set an engineer override on a module or module+HTTP method (AUTO | MUST_HAVE | NOT_AVAILABLE).
 * Example: mark "tokens.PATCH" as MUST_HAVE before running tests so it appears in Client Gaps,
 * or mark "chargingprofiles.ALL" / "tariffs.DELETE" as NOT_AVAILABLE so impacted tests can be marked N/A.
 */
async function updateEndpointOverride(projectDoc, { module: modId, method = "ALL", state = "AUTO", note = "", user } = {}) {
  const cleanMod = String(modId || "").trim().toLowerCase();
  const cleanMethod = String(method || "ALL").trim().toUpperCase();
  const cleanState = String(state || "AUTO").trim().toUpperCase();
  if (!cleanMod) throw new Error("module identifier is required.");
  if (![...HTTP_VERBS, "ALL"].includes(cleanMethod)) {
    throw new Error(`Invalid HTTP method "${cleanMethod}".`);
  }
  if (!["AUTO", "MUST_HAVE", "NOT_AVAILABLE"].includes(cleanState)) {
    throw new Error(`Invalid override state "${cleanState}".`);
  }

  const baseMatrix = projectDoc.lastEndpointMatrix
    ? { ...projectDoc.lastEndpointMatrix }
    : {
        checkedAt: null,
        role: String(projectDoc.ocpiConfig?.role || "CPO").toUpperCase(),
        version: String(projectDoc.ocpiConfig?.version || "2.2.1"),
        versionDetailsUrl: projectDoc.ocpiConfig?.discoveredVersionDetailsUrl || null,
        probesExecuted: false,
        summary: {
          level1Required: 0,
          level1Available: 0,
          level1Missing: 0,
          totalModules: 0,
          advertisedCount: 0,
          http200WithOcpiError: 0,
          invalidEnvelopeCount: 0,
          mustHaveGaps: 0,
          markedNotAvailable: 0,
          checklistTotal: 0,
          checklistPass: 0,
          checklistFail: 0,
          checklistWarn: 0,
          checklistSkip: 0,
        },
        overrides: {},
        modules: [],
        checklist: [],
      };

  const overrides = { ...(baseMatrix.overrides || {}) };
  const key = `${cleanMod}.${cleanMethod}`;
  if (cleanState === "AUTO") {
    delete overrides[key];
  } else {
    overrides[key] = {
      state: cleanState,
      note: String(note || "").trim().slice(0, 300),
      updatedBy: user?.displayName || user?.username || "Engineer",
      updatedAt: new Date(),
    };
  }
  baseMatrix.overrides = overrides;
  baseMatrix.summary = {
    ...(baseMatrix.summary || {}),
    mustHaveGaps: Object.entries(overrides).filter(([k, ov]) => {
      if (ov?.state !== "MUST_HAVE") return false;
      const [mId, verb] = k.split(".");
      const modEntry = (baseMatrix.modules || []).find((r) => r.identifier === mId);
      if (!modEntry) return true;
      if (verb === "ALL") return !modEntry.advertised;
      const mRes = modEntry.methods?.[verb];
      return !mRes || !["EXISTS", "EXISTS_ALLOW_HEADER", "EXISTS_NOT_FOUND_OK"].includes(mRes.status);
    }).length,
    markedNotAvailable: Object.values(overrides).filter((ov) => ov?.state === "NOT_AVAILABLE").length,
  };

  projectDoc.lastEndpointMatrix = baseMatrix;
  projectDoc.markModified("lastEndpointMatrix");
  await projectDoc.save();
  return { key, override: overrides[key] || null, matrix: baseMatrix };
}

/**
 * Mark an individual pre-check checklist item as CONFIRMED / ISSUE / PENDING.
 */
async function updateEndpointChecklistItem(projectDoc, itemId, { reviewStatus, reviewNotes, user } = {}) {
  const matrix = projectDoc.lastEndpointMatrix;
  if (!matrix || !Array.isArray(matrix.checklist)) {
    throw new Error("No endpoint matrix found. Run 'Check Endpoint Matrix' first.");
  }
  const idx = matrix.checklist.findIndex((c) => c.id === itemId);
  if (idx === -1) {
    throw new Error(`Checklist item "${itemId}" not found.`);
  }
  const allowed = ["PENDING", "CONFIRMED", "ISSUE"];
  const next = allowed.includes(String(reviewStatus || "").toUpperCase())
    ? String(reviewStatus).toUpperCase()
    : "CONFIRMED";

  matrix.checklist[idx] = {
    ...matrix.checklist[idx],
    reviewStatus: next,
    reviewedBy: next === "PENDING" ? "" : (user?.displayName || user?.username || "Engineer"),
    reviewedAt: next === "PENDING" ? null : new Date(),
    reviewNotes: reviewNotes !== undefined ? String(reviewNotes || "").trim().slice(0, 500) : (matrix.checklist[idx].reviewNotes || ""),
  };
  projectDoc.lastEndpointMatrix = matrix;
  projectDoc.markModified("lastEndpointMatrix");
  await projectDoc.save();
  return { item: matrix.checklist[idx], matrix };
}

module.exports = {
  MODULE_NAME_TO_IDENTIFIER,
  getOcpi221SpecMatrix,
  getOcpi221SubEndpoints,
  checkEndpointMatrix,
  inspectOcpiProbeResponse,
  updateEndpointChecklistItem,
  updateEndpointOverride,
  findImpactedTestCases,
  computeTestCaseEndpointImpact,
};
