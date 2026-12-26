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
 * Check OCPI 2.2.1 endpoint & HTTP method availability by calling:
 * 1) GET /versions -> exact version_details URL
 * 2) GET <version_details URL> -> exact endpoints[] list
 * 3) Optional safe non-destructive GET/OPTIONS probes (NEVER executes real DELETE/POST/PUT mutations!)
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
  if (detailUrl) {
    const detRes = await executeHttpRequest({ method: "GET", url: detailUrl, headers, timeoutMs });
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
  let level1Required = 0;
  let level1Available = 0;
  let level1Missing = 0;

  for (const mod of specModules) {
    let epUrl = "";
    let advertised = false;
    let advertisedRole = null;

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

    if (mod.level === "LEVEL_1") {
      level1Required += 1;
      if (advertised && (mod.expectedRole === "COMMON" || mod.expectedRole === "ANY" || advertisedRole === mod.expectedRole)) {
        level1Available += 1;
      } else {
        level1Missing += 1;
      }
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
          desc: meta?.desc || "n/a",
        };
        continue;
      }

      if (!advertised) {
        methodResults[verb] = {
          spec: meta.spec,
          status: "MISSING_IN_DETAILS",
          httpStatus: null,
          desc: meta.desc,
        };
        continue;
      }

      if (!runProbes) {
        methodResults[verb] = {
          spec: meta.spec,
          status: "ADVERTISED_NOT_PROBED",
          httpStatus: null,
          desc: meta.desc,
        };
        continue;
      }

      if (meta.safeProbe && verb === "GET") {
        const cleanUrl = epUrl.replace(/\/+$/, "");
        const probeUrl =
          mod.identifier === "versions"
            ? epUrl
            : `${cleanUrl}${meta.suffix || ""}${meta.query || ""}`;
        const gRes = await executeHttpRequest({
          method: "GET",
          url: probeUrl,
          headers,
          timeoutMs: Math.min(timeoutMs, 8000),
        });
        if (!gRes.ok) {
          methodResults[verb] = {
            spec: meta.spec,
            status: "UNREACHABLE",
            httpStatus: null,
            desc: `${meta.desc} (${gRes.networkError})`,
          };
        } else {
          const code = gRes.response.httpStatus;
          let st = "EXISTS";
          if (code === 404 && !meta.suffix) st = "NOT_FOUND";
          else if (code === 405) st = "METHOD_NOT_ALLOWED";
          methodResults[verb] = {
            spec: meta.spec,
            status: st,
            httpStatus: code,
            desc: meta.desc,
          };
        }
      } else if (allowedFromOptions.includes(verb)) {
        methodResults[verb] = {
          spec: meta.spec,
          status: "EXISTS_ALLOW_HEADER",
          httpStatus: null,
          desc: meta.desc,
        };
      } else {
        methodResults[verb] = {
          spec: meta.spec,
          status: "ADVERTISED_NOT_PROBED",
          httpStatus: null,
          desc: `${meta.desc} (skipped destructive write probe — verified via test suite)`,
        };
      }
    }

    results.push({
      identifier: mod.identifier,
      label: mod.label,
      level: mod.level,
      expectedRole: mod.expectedRole,
      advertised,
      advertisedRole,
      roleMatch:
        !advertised
          ? false
          : mod.expectedRole === "COMMON" ||
            mod.expectedRole === "ANY" ||
            advertisedRole === mod.expectedRole,
      url: epUrl || null,
      allowHeader: allowedFromOptions,
      methods: methodResults,
    });
  }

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
    },
    modules: results,
  };

  projectDoc.lastEndpointMatrix = matrix;
  await projectDoc.save();
  return matrix;
}

module.exports = {
  getOcpi221SpecMatrix,
  checkEndpointMatrix,
};
