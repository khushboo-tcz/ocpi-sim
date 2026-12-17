/**
 * OCPI 2.2.1 Request & Response JSON Schema Validator
 * - Zero-dependency, works in both browser (window.OcpiValidator) and Node.js (module.exports)
 * - Validates both INBOUND and OUTBOUND OCPI 2.2.1 requests, response envelopes, and module payloads.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.OcpiValidator = factory();
  }
})(typeof self !== "undefined" ? self : this, function () {
  const ENUMS = {
    ROLE: new Set(["CPO", "EMSP", "HUB", "NAP", "NSP", "OTHER", "SCSP"]),
    INTERFACE_ROLE: new Set(["SENDER", "RECEIVER"]),
    MODULE_ID: new Set([
      "cdrs",
      "chargingprofiles",
      "commands",
      "credentials",
      "hubclientinfo",
      "locations",
      "sessions",
      "tariffs",
      "tokens",
    ]),
    EVSE_STATUS: new Set([
      "AVAILABLE",
      "BLOCKED",
      "CHARGING",
      "INOPERATIVE",
      "OUTOFORDER",
      "PLANNED",
      "REMOVED",
      "RESERVED",
      "UNKNOWN",
    ]),
    CONNECTOR_STANDARD: new Set([
      "CHADEMO", "CHAOJI", "DOMESTIC_A", "DOMESTIC_B", "DOMESTIC_C", "DOMESTIC_D",
      "DOMESTIC_E", "DOMESTIC_F", "DOMESTIC_G", "DOMESTIC_H", "DOMESTIC_I", "DOMESTIC_J",
      "DOMESTIC_K", "DOMESTIC_L", "DOMESTIC_M", "DOMESTIC_N", "DOMESTIC_O", "GBT_AC",
      "GBT_DC", "IEC_60309_2_single_16", "IEC_60309_2_three_16", "IEC_60309_2_three_32",
      "IEC_60309_2_three_64", "IEC_62196_T1", "IEC_62196_T1_COMBO", "IEC_62196_T2",
      "IEC_62196_T2_COMBO", "IEC_62196_T3A", "IEC_62196_T3C", "NEMA_5_20", "NEMA_6_30",
      "NEMA_6_50", "NEMA_10_30", "NEMA_10_50", "NEMA_14_30", "NEMA_14_50",
      "PANTOGRAPH_BOTTOM_UP", "PANTOGRAPH_HIGH_VIEW", "TESLA_R", "TESLA_S",
    ]),
    CONNECTOR_FORMAT: new Set(["SOCKET", "CABLE"]),
    POWER_TYPE: new Set(["AC_1_PHASE", "AC_2_PHASE", "AC_2_PHASE_SPLIT", "AC_3_PHASE", "DC"]),
    TARIFF_TYPE: new Set(["AD_HOC_PAYMENT", "PROFILE_CHEAP", "PROFILE_FAST", "PROFILE_GREEN", "REGULAR"]),
    TARIFF_DIM_TYPE: new Set(["ENERGY", "FLAT", "PARKING_TIME", "TIME"]),
    TOKEN_TYPE: new Set(["AD_HOC_USER", "APP_USER", "OTHER", "RFID"]),
    WHITELIST_TYPE: new Set(["ALWAYS", "ALLOWED", "ALLOWED_OFFLINE", "NEVER"]),
    ALLOWED_TYPE: new Set(["ALLOWED", "BLOCKED", "EXPIRED", "NO_CREDIT", "NOT_ALLOWED"]),
    AUTH_METHOD: new Set(["AUTH_REQUEST", "COMMAND", "WHITELIST"]),
    SESSION_STATUS: new Set(["ACTIVE", "COMPLETED", "INVALID", "PENDING", "RESERVATION"]),
    CDR_DIM_TYPE: new Set([
      "CURRENT", "ENERGY", "ENERGY_EXPORT", "ENERGY_IMPORT", "MAX_CURRENT", "MIN_CURRENT",
      "MAX_POWER", "MIN_POWER", "PARKING_TIME", "POWER", "RESERVATION_TIME", "STATE_OF_CHARGE", "TIME",
    ]),
    COMMAND_RESPONSE_TYPE: new Set(["NOT_SUPPORTED", "REJECTED", "ACCEPTED", "UNKNOWN_SESSION"]),
    COMMAND_RESULT_TYPE: new Set([
      "ACCEPTED", "CANCELED_RESERVATION", "EVSE_OCCUPIED", "EVSE_INOPERATIVE",
      "FAILED", "NOT_SUPPORTED", "REJECTED", "TIMEOUT", "UNKNOWN_RESERVATION",
    ]),
    CHARGING_RATE_UNIT: new Set(["W", "A"]),
    CHARGING_PROFILE_RESPONSE_TYPE: new Set(["ACCEPTED", "NOT_SUPPORTED", "REJECTED", "TOO_OFTEN", "UNKNOWN_SESSION"]),
    CHARGING_PROFILE_RESULT_TYPE: new Set(["ACCEPTED", "REJECTED", "UNKNOWN"]),
  };

  const RFC3339_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;
  const URL_RE = /^https?:\/\/.+/i;

  function isObj(v) {
    return v !== null && typeof v === "object" && !Array.isArray(v);
  }

  function createCtx() {
    return {
      errors: [],
      warnings: [],
      err(path, message) {
        this.errors.push({ path: path || "$", message });
      },
      warn(path, message) {
        this.warnings.push({ path: path || "$", message });
      },
    };
  }

  function checkString(ctx, obj, key, path, { required = false, minLen = 0, maxLen = null, regex = null, enumSet = null, label = null } = {}) {
    const val = obj?.[key];
    const p = `${path}.${key}`;
    if (val === undefined || val === null || val === "") {
      if (required) ctx.err(p, `Missing required field (${label || "string"})`);
      return;
    }
    if (typeof val !== "string") {
      ctx.err(p, `Expected string, got ${typeof val}`);
      return;
    }
    if (minLen > 0 && val.length < minLen) {
      ctx.err(p, `String length ${val.length} is shorter than minimum ${minLen}`);
    }
    if (maxLen !== null && val.length > maxLen) {
      ctx.err(p, `String length ${val.length} exceeds OCPI 2.2.1 max length ${maxLen}`);
    }
    if (regex && !regex.test(val)) {
      ctx.err(p, `Invalid format for "${val}"${label ? ` (expected ${label})` : ""}`);
    }
    if (enumSet && !enumSet.has(val)) {
      ctx.err(p, `"${val}" is not a valid OCPI 2.2.1 ${label || key} value`);
    }
  }

  function checkNumber(ctx, obj, key, path, { required = false, min = null, integer = false } = {}) {
    const val = obj?.[key];
    const p = `${path}.${key}`;
    if (val === undefined || val === null) {
      if (required) ctx.err(p, "Missing required number");
      return;
    }
    if (typeof val !== "number" || Number.isNaN(val)) {
      ctx.err(p, `Expected number, got ${typeof val}`);
      return;
    }
    if (integer && !Number.isInteger(val)) {
      ctx.err(p, `Expected integer, got ${val}`);
    }
    if (min !== null && val < min) {
      ctx.err(p, `Value ${val} must be >= ${min}`);
    }
  }

  function checkBool(ctx, obj, key, path, { required = false } = {}) {
    const val = obj?.[key];
    const p = `${path}.${key}`;
    if (val === undefined || val === null) {
      if (required) ctx.err(p, "Missing required boolean");
      return;
    }
    if (typeof val !== "boolean") {
      ctx.err(p, `Expected boolean, got ${typeof val}`);
    }
  }

  function checkTimestamp(ctx, obj, key, path, { required = false } = {}) {
    checkString(ctx, obj, key, path, { required, regex: RFC3339_RE, label: "RFC 3339 DateTime" });
  }

  function checkPrice(ctx, val, path, required = false) {
    if (val === undefined || val === null) {
      if (required) ctx.err(path, "Missing required Price object");
      return;
    }
    if (!isObj(val)) {
      ctx.err(path, "Expected Price object { excl_vat, incl_vat? }");
      return;
    }
    checkNumber(ctx, val, "excl_vat", path, { required: true });
    if (val.incl_vat !== undefined && val.incl_vat !== null) {
      checkNumber(ctx, val, "incl_vat", path, { required: false });
    }
  }

  function checkGeoLocation(ctx, val, path, required = false) {
    if (val === undefined || val === null) {
      if (required) ctx.err(path, "Missing required GeoLocation { latitude, longitude }");
      return;
    }
    if (!isObj(val)) {
      ctx.err(path, "Expected GeoLocation object");
      return;
    }
    checkString(ctx, val, "latitude", path, { required: true, maxLen: 10 });
    checkString(ctx, val, "longitude", path, { required: true, maxLen: 11 });
  }

  /* ------------------------------------------------------------------------ */
  /* MODULE OBJECT VALIDATORS (OCPI 2.2.1)                                    */
  /* ------------------------------------------------------------------------ */

  function validateVersionsList(ctx, data, path) {
    if (!Array.isArray(data)) {
      ctx.err(path, "Expected array of Version objects");
      return;
    }
    data.forEach((item, i) => {
      const p = `${path}[${i}]`;
      if (!isObj(item)) return ctx.err(p, "Expected Version object");
      checkString(ctx, item, "version", p, { required: true, maxLen: 10 });
      checkString(ctx, item, "url", p, { required: true, regex: URL_RE, label: "URL" });
    });
  }

  function validateVersionDetails(ctx, data, path) {
    if (!isObj(data)) return ctx.err(path, "Expected VersionDetails object");
    checkString(ctx, data, "version", path, { required: true, maxLen: 10 });
    if (!Array.isArray(data.endpoints)) {
      ctx.err(`${path}.endpoints`, "Missing required endpoints array");
      return;
    }
    data.endpoints.forEach((ep, i) => {
      const p = `${path}.endpoints[${i}]`;
      if (!isObj(ep)) return ctx.err(p, "Expected Endpoint object");
      checkString(ctx, ep, "identifier", p, { required: true, enumSet: ENUMS.MODULE_ID, label: "ModuleID" });
      checkString(ctx, ep, "role", p, { required: true, enumSet: ENUMS.INTERFACE_ROLE, label: "InterfaceRole" });
      checkString(ctx, ep, "url", p, { required: true, regex: URL_RE, label: "URL" });
    });
  }

  function validateCredentials(ctx, data, path) {
    if (!isObj(data)) return ctx.err(path, "Expected Credentials object");
    checkString(ctx, data, "token", path, { required: true, maxLen: 64 });
    checkString(ctx, data, "url", path, { required: true, regex: URL_RE, label: "Versions URL" });
    if (!Array.isArray(data.roles) || data.roles.length === 0) {
      ctx.err(`${path}.roles`, "Missing required non-empty roles array");
      return;
    }
    data.roles.forEach((r, i) => {
      const p = `${path}.roles[${i}]`;
      if (!isObj(r)) return ctx.err(p, "Expected CredentialsRole object");
      checkString(ctx, r, "role", p, { required: true, enumSet: ENUMS.ROLE, label: "Role" });
      checkString(ctx, r, "party_id", p, { required: true, minLen: 1, maxLen: 3, label: "3-char party_id" });
      checkString(ctx, r, "country_code", p, { required: true, minLen: 2, maxLen: 2, label: "2-char country_code" });
      if (!isObj(r.business_details)) {
        ctx.err(`${p}.business_details`, "Missing required business_details object");
      } else {
        checkString(ctx, r.business_details, "name", `${p}.business_details`, { required: true, maxLen: 100 });
      }
    });
  }

  function validateConnector(ctx, c, path, isPatch = false) {
    if (!isObj(c)) return ctx.err(path, "Expected Connector object");
    checkString(ctx, c, "id", path, { required: !isPatch, maxLen: 36 });
    checkString(ctx, c, "standard", path, { required: !isPatch, enumSet: ENUMS.CONNECTOR_STANDARD, label: "ConnectorType" });
    checkString(ctx, c, "format", path, { required: !isPatch, enumSet: ENUMS.CONNECTOR_FORMAT, label: "ConnectorFormat" });
    checkString(ctx, c, "power_type", path, { required: !isPatch, enumSet: ENUMS.POWER_TYPE, label: "PowerType" });
    checkNumber(ctx, c, "max_voltage", path, { required: !isPatch, min: 1, integer: true });
    checkNumber(ctx, c, "max_amperage", path, { required: !isPatch, min: 1, integer: true });
    checkTimestamp(ctx, c, "last_updated", path, { required: !isPatch });
  }

  function validateEvse(ctx, evse, path, isPatch = false) {
    if (!isObj(evse)) return ctx.err(path, "Expected EVSE object");
    checkString(ctx, evse, "uid", path, { required: !isPatch, maxLen: 36 });
    checkString(ctx, evse, "status", path, { required: !isPatch, enumSet: ENUMS.EVSE_STATUS, label: "EVSE Status" });
    checkTimestamp(ctx, evse, "last_updated", path, { required: !isPatch });
    if (evse.connectors !== undefined) {
      if (!Array.isArray(evse.connectors) || (!isPatch && evse.connectors.length === 0)) {
        ctx.err(`${path}.connectors`, "Expected non-empty connectors array");
      } else {
        evse.connectors.forEach((c, i) => validateConnector(ctx, c, `${path}.connectors[${i}]`, isPatch));
      }
    } else if (!isPatch) {
      ctx.err(`${path}.connectors`, "Missing required connectors array");
    }
  }

  function validateLocation(ctx, loc, path, isPatch = false) {
    if (!isObj(loc)) return ctx.err(path, "Expected Location object");
    checkString(ctx, loc, "country_code", path, { required: !isPatch, minLen: 2, maxLen: 2, label: "ISO 3166-1 alpha-2" });
    checkString(ctx, loc, "party_id", path, { required: !isPatch, minLen: 1, maxLen: 3 });
    checkString(ctx, loc, "id", path, { required: !isPatch, maxLen: 36 });
    checkBool(ctx, loc, "publish", path, { required: !isPatch });
    checkString(ctx, loc, "address", path, { required: !isPatch, maxLen: 45 });
    checkString(ctx, loc, "city", path, { required: !isPatch, maxLen: 45 });
    checkString(ctx, loc, "country", path, { required: !isPatch, minLen: 3, maxLen: 3, label: "ISO 3166-1 alpha-3" });
    checkGeoLocation(ctx, loc.coordinates, `${path}.coordinates`, !isPatch);
    checkString(ctx, loc, "time_zone", path, { required: !isPatch, maxLen: 255 });
    checkTimestamp(ctx, loc, "last_updated", path, { required: !isPatch });
    if (Array.isArray(loc.evses)) {
      loc.evses.forEach((e, i) => validateEvse(ctx, e, `${path}.evses[${i}]`, isPatch));
    }
  }

  function validateTariff(ctx, t, path, isPatch = false) {
    if (!isObj(t)) return ctx.err(path, "Expected Tariff object");
    checkString(ctx, t, "country_code", path, { required: !isPatch, minLen: 2, maxLen: 2 });
    checkString(ctx, t, "party_id", path, { required: !isPatch, minLen: 1, maxLen: 3 });
    checkString(ctx, t, "id", path, { required: !isPatch, maxLen: 36 });
    checkString(ctx, t, "currency", path, { required: !isPatch, minLen: 3, maxLen: 3, label: "ISO 4217 3-char currency" });
    if (t.type !== undefined) {
      checkString(ctx, t, "type", path, { enumSet: ENUMS.TARIFF_TYPE, label: "TariffType" });
    }
    if (!Array.isArray(t.elements) || (!isPatch && t.elements.length === 0)) {
      if (!isPatch || t.elements !== undefined) ctx.err(`${path}.elements`, "Expected non-empty elements array");
    } else {
      t.elements.forEach((el, i) => {
        const ep = `${path}.elements[${i}]`;
        if (!isObj(el) || !Array.isArray(el.price_components) || !el.price_components.length) {
          ctx.err(`${ep}.price_components`, "Expected non-empty price_components array");
          return;
        }
        el.price_components.forEach((pc, j) => {
          const pp = `${ep}.price_components[${j}]`;
          if (!isObj(pc)) return ctx.err(pp, "Expected PriceComponent object");
          checkString(ctx, pc, "type", pp, { required: true, enumSet: ENUMS.TARIFF_DIM_TYPE, label: "TariffDimensionType" });
          checkNumber(ctx, pc, "price", pp, { required: true });
          checkNumber(ctx, pc, "step_size", pp, { required: true, min: 1, integer: true });
        });
      });
    }
    checkTimestamp(ctx, t, "last_updated", path, { required: !isPatch });
  }

  function validateToken(ctx, tok, path, isPatch = false) {
    if (!isObj(tok)) return ctx.err(path, "Expected Token object");
    checkString(ctx, tok, "country_code", path, { required: !isPatch, minLen: 2, maxLen: 2 });
    checkString(ctx, tok, "party_id", path, { required: !isPatch, minLen: 1, maxLen: 3 });
    checkString(ctx, tok, "uid", path, { required: !isPatch, maxLen: 36 });
    checkString(ctx, tok, "type", path, { required: !isPatch, enumSet: ENUMS.TOKEN_TYPE, label: "TokenType" });
    checkString(ctx, tok, "contract_id", path, { required: !isPatch, maxLen: 36 });
    checkString(ctx, tok, "issuer", path, { required: !isPatch, maxLen: 64 });
    checkBool(ctx, tok, "valid", path, { required: !isPatch });
    checkString(ctx, tok, "whitelist", path, { required: !isPatch, enumSet: ENUMS.WHITELIST_TYPE, label: "WhitelistType" });
    checkTimestamp(ctx, tok, "last_updated", path, { required: !isPatch });
  }

  function validateAuthorizationInfo(ctx, info, path) {
    if (!isObj(info)) return ctx.err(path, "Expected AuthorizationInfo object");
    checkString(ctx, info, "allowed", path, { required: true, enumSet: ENUMS.ALLOWED_TYPE, label: "AllowedType" });
    if (!isObj(info.token)) {
      ctx.err(`${path}.token`, "Missing required token object");
    } else {
      validateToken(ctx, info.token, `${path}.token`, false);
    }
  }

  function validateCdrToken(ctx, tok, path) {
    if (!isObj(tok)) return ctx.err(path, "Missing required cdr_token object");
    checkString(ctx, tok, "country_code", path, { required: true, minLen: 2, maxLen: 2 });
    checkString(ctx, tok, "party_id", path, { required: true, minLen: 1, maxLen: 3 });
    checkString(ctx, tok, "uid", path, { required: true, maxLen: 36 });
    checkString(ctx, tok, "type", path, { required: true, enumSet: ENUMS.TOKEN_TYPE, label: "TokenType" });
    checkString(ctx, tok, "contract_id", path, { required: true, maxLen: 36 });
  }

  function validateChargingPeriods(ctx, periods, path) {
    if (!Array.isArray(periods)) return ctx.err(path, "Expected charging_periods array");
    periods.forEach((cp, i) => {
      const p = `${path}[${i}]`;
      if (!isObj(cp)) return ctx.err(p, "Expected ChargingPeriod object");
      checkTimestamp(ctx, cp, "start_date_time", p, { required: true });
      if (!Array.isArray(cp.dimensions) || !cp.dimensions.length) {
        ctx.err(`${p}.dimensions`, "Expected non-empty dimensions array");
      } else {
        cp.dimensions.forEach((d, j) => {
          const dp = `${p}.dimensions[${j}]`;
          checkString(ctx, d, "type", dp, { required: true, enumSet: ENUMS.CDR_DIM_TYPE, label: "CdrDimensionType" });
          checkNumber(ctx, d, "volume", dp, { required: true });
        });
      }
    });
  }

  function validateSession(ctx, s, path, isPatch = false) {
    if (!isObj(s)) return ctx.err(path, "Expected Session object");
    checkString(ctx, s, "country_code", path, { required: !isPatch, minLen: 2, maxLen: 2 });
    checkString(ctx, s, "party_id", path, { required: !isPatch, minLen: 1, maxLen: 3 });
    checkString(ctx, s, "id", path, { required: !isPatch, maxLen: 36 });
    checkTimestamp(ctx, s, "start_date_time", path, { required: !isPatch });
    checkNumber(ctx, s, "kwh", path, { required: !isPatch, min: 0 });
    if (!isPatch || s.cdr_token !== undefined) validateCdrToken(ctx, s.cdr_token, `${path}.cdr_token`);
    checkString(ctx, s, "auth_method", path, { required: !isPatch, enumSet: ENUMS.AUTH_METHOD, label: "AuthMethod" });
    checkString(ctx, s, "location_id", path, { required: !isPatch, maxLen: 36 });
    checkString(ctx, s, "evse_uid", path, { required: !isPatch, maxLen: 36 });
    checkString(ctx, s, "connector_id", path, { required: !isPatch, maxLen: 36 });
    checkString(ctx, s, "currency", path, { required: !isPatch, minLen: 3, maxLen: 3 });
    checkString(ctx, s, "status", path, { required: !isPatch, enumSet: ENUMS.SESSION_STATUS, label: "SessionStatus" });
    if (s.total_cost !== undefined) checkPrice(ctx, s.total_cost, `${path}.total_cost`, false);
    if (s.charging_periods !== undefined) validateChargingPeriods(ctx, s.charging_periods, `${path}.charging_periods`);
    checkTimestamp(ctx, s, "last_updated", path, { required: !isPatch });
  }

  function validateCdr(ctx, cdr, path) {
    if (!isObj(cdr)) return ctx.err(path, "Expected CDR object");
    checkString(ctx, cdr, "country_code", path, { required: true, minLen: 2, maxLen: 2 });
    checkString(ctx, cdr, "party_id", path, { required: true, minLen: 1, maxLen: 3 });
    checkString(ctx, cdr, "id", path, { required: true, maxLen: 39 });
    checkTimestamp(ctx, cdr, "start_date_time", path, { required: true });
    checkTimestamp(ctx, cdr, "end_date_time", path, { required: true });
    validateCdrToken(ctx, cdr.cdr_token, `${path}.cdr_token`);
    checkString(ctx, cdr, "auth_method", path, { required: true, enumSet: ENUMS.AUTH_METHOD, label: "AuthMethod" });
    if (!isObj(cdr.cdr_location)) {
      ctx.err(`${path}.cdr_location`, "Missing required cdr_location object");
    } else {
      const lp = `${path}.cdr_location`;
      checkString(ctx, cdr.cdr_location, "id", lp, { required: true, maxLen: 36 });
      checkString(ctx, cdr.cdr_location, "address", lp, { required: true, maxLen: 45 });
      checkString(ctx, cdr.cdr_location, "city", lp, { required: true, maxLen: 45 });
      checkString(ctx, cdr.cdr_location, "country", lp, { required: true, minLen: 3, maxLen: 3 });
      checkGeoLocation(ctx, cdr.cdr_location.coordinates, `${lp}.coordinates`, true);
      checkString(ctx, cdr.cdr_location, "evse_uid", lp, { required: true, maxLen: 36 });
      checkString(ctx, cdr.cdr_location, "connector_id", lp, { required: true, maxLen: 36 });
      checkString(ctx, cdr.cdr_location, "connector_standard", lp, { required: true, enumSet: ENUMS.CONNECTOR_STANDARD, label: "ConnectorType" });
      checkString(ctx, cdr.cdr_location, "connector_format", lp, { required: true, enumSet: ENUMS.CONNECTOR_FORMAT, label: "ConnectorFormat" });
      checkString(ctx, cdr.cdr_location, "connector_power_type", lp, { required: true, enumSet: ENUMS.POWER_TYPE, label: "PowerType" });
    }
    checkString(ctx, cdr, "currency", path, { required: true, minLen: 3, maxLen: 3 });
    if (!Array.isArray(cdr.charging_periods) || !cdr.charging_periods.length) {
      ctx.err(`${path}.charging_periods`, "Missing required non-empty charging_periods array");
    } else {
      validateChargingPeriods(ctx, cdr.charging_periods, `${path}.charging_periods`);
    }
    checkPrice(ctx, cdr.total_cost, `${path}.total_cost`, true);
    checkNumber(ctx, cdr, "total_energy", path, { required: true, min: 0 });
    checkNumber(ctx, cdr, "total_time", path, { required: true, min: 0 });
    checkTimestamp(ctx, cdr, "last_updated", path, { required: true });
  }

  function validateCommandRequest(ctx, body, path, cmdType) {
    if (!isObj(body)) return ctx.err(path, "Expected Command request object");
    if (cmdType === "CALLBACK") {
      checkString(ctx, body, "result", path, { required: true, enumSet: ENUMS.COMMAND_RESULT_TYPE, label: "CommandResultType" });
      return;
    }
    checkString(ctx, body, "response_url", path, { required: true, regex: URL_RE, label: "Callback URL" });
    if (cmdType === "START_SESSION") {
      if (!isObj(body.token)) ctx.err(`${path}.token`, "Missing required token object");
      else validateToken(ctx, body.token, `${path}.token`, false);
      checkString(ctx, body, "location_id", path, { required: true, maxLen: 36 });
    } else if (cmdType === "STOP_SESSION") {
      checkString(ctx, body, "session_id", path, { required: true, maxLen: 36 });
    } else if (cmdType === "RESERVE_NOW") {
      if (!isObj(body.token)) ctx.err(`${path}.token`, "Missing required token object");
      else validateToken(ctx, body.token, `${path}.token`, false);
      checkTimestamp(ctx, body, "expiry_date", path, { required: true });
      checkString(ctx, body, "reservation_id", path, { required: true, maxLen: 36 });
      checkString(ctx, body, "location_id", path, { required: true, maxLen: 36 });
    } else if (cmdType === "CANCEL_RESERVATION") {
      checkString(ctx, body, "reservation_id", path, { required: true, maxLen: 36 });
    } else if (cmdType === "UNLOCK_CONNECTOR") {
      checkString(ctx, body, "location_id", path, { required: true, maxLen: 36 });
      checkString(ctx, body, "evse_uid", path, { required: true, maxLen: 36 });
      checkString(ctx, body, "connector_id", path, { required: true, maxLen: 36 });
    }
  }

  function validateCommandResponse(ctx, data, path) {
    if (!isObj(data)) return ctx.err(path, "Expected CommandResponse object");
    checkString(ctx, data, "result", path, { required: true, enumSet: ENUMS.COMMAND_RESPONSE_TYPE, label: "CommandResponseType" });
    checkNumber(ctx, data, "timeout", path, { required: true, min: 0, integer: true });
  }

  function validateChargingProfileRequest(ctx, body, path) {
    if (!isObj(body)) return ctx.err(path, "Expected SetChargingProfile object");
    checkString(ctx, body, "response_url", path, { required: true, regex: URL_RE, label: "Callback URL" });
    if (!isObj(body.charging_profile)) {
      ctx.err(`${path}.charging_profile`, "Missing required charging_profile object");
    } else {
      checkString(ctx, body.charging_profile, "charging_rate_unit", `${path}.charging_profile`, {
        required: true,
        enumSet: ENUMS.CHARGING_RATE_UNIT,
        label: "ChargingRateUnit",
      });
    }
  }

  /* ------------------------------------------------------------------------ */
  /* ROUTE / MODULE DETECTION                                                 */
  /* ------------------------------------------------------------------------ */

  function cleanPathname(rawUrl) {
    if (!rawUrl) return "";
    try {
      const u = rawUrl.startsWith("http") ? new URL(rawUrl) : new URL(rawUrl, "http://local");
      return u.pathname.replace(/\/+$/, "").toLowerCase();
    } catch {
      return String(rawUrl).split("?")[0].replace(/\/+$/, "").toLowerCase();
    }
  }

  function detectEndpointSchema(method, url, moduleHint) {
    const m = String(method || "GET").toUpperCase();
    const p = cleanPathname(url);
    const mod = String(moduleHint || "").toLowerCase();

    if (p.endsWith("/versions") || mod === "versions") {
      return { module: "VERSIONS", schema: "Version[]", key: "VERSIONS_LIST", method: m };
    }
    if (/\/(2\.2\.1|2\.2)(\/details)?$/.test(p)) {
      return { module: "VERSIONS", schema: "VersionDetails", key: "VERSION_DETAILS", method: m };
    }
    if (p.includes("/credentials") || mod === "credentials") {
      return { module: "CREDENTIALS", schema: "Credentials", key: "CREDENTIALS", method: m };
    }
    if (p.includes("/commands") || mod === "commands") {
      if (p.includes("/start_session")) {
        const isCallback = /\/start_session\/[^/]+$/.test(p);
        return { module: "COMMANDS", schema: isCallback ? "CommandResult (Callback)" : "StartSession", key: isCallback ? "COMMAND_CALLBACK" : "CMD_START_SESSION", method: m };
      }
      if (p.includes("/stop_session")) {
        const isCallback = /\/stop_session\/[^/]+$/.test(p);
        return { module: "COMMANDS", schema: isCallback ? "CommandResult (Callback)" : "StopSession", key: isCallback ? "COMMAND_CALLBACK" : "CMD_STOP_SESSION", method: m };
      }
      if (p.includes("/reserve_now")) {
        const isCallback = /\/reserve_now\/[^/]+$/.test(p);
        return { module: "COMMANDS", schema: isCallback ? "CommandResult (Callback)" : "ReserveNow", key: isCallback ? "COMMAND_CALLBACK" : "CMD_RESERVE_NOW", method: m };
      }
      if (p.includes("/cancel_reservation")) {
        const isCallback = /\/cancel_reservation\/[^/]+$/.test(p);
        return { module: "COMMANDS", schema: isCallback ? "CommandResult (Callback)" : "CancelReservation", key: isCallback ? "COMMAND_CALLBACK" : "CMD_CANCEL_RESERVATION", method: m };
      }
      if (p.includes("/unlock_connector")) {
        const isCallback = /\/unlock_connector\/[^/]+$/.test(p);
        return { module: "COMMANDS", schema: isCallback ? "CommandResult (Callback)" : "UnlockConnector", key: isCallback ? "COMMAND_CALLBACK" : "CMD_UNLOCK_CONNECTOR", method: m };
      }
      return { module: "COMMANDS", schema: "Command", key: "COMMAND_GENERIC", method: m };
    }
    if (p.includes("/locations") || mod === "locations") {
      const afterLoc = p.split("/locations")[1] || "";
      const segs = afterLoc.split("/").filter(Boolean);
      // eMSP receiver: /locations/{cc}/{party}/{locId}[/{evseUid}[/{connId}]]
      // CPO sender:    /locations[/{locId}[/{evseUid}[/{connId}]]]
      const isEmspPath = p.includes("/emsp/");
      const depthOffset = isEmspPath ? 2 : 0;
      const resourceDepth = Math.max(0, segs.length - depthOffset);
      if (resourceDepth >= 3) return { module: "LOCATIONS", schema: "Connector", key: "CONNECTOR", method: m };
      if (resourceDepth === 2) return { module: "LOCATIONS", schema: "EVSE", key: "EVSE", method: m };
      return { module: "LOCATIONS", schema: m === "GET" && resourceDepth === 0 ? "Location[]" : "Location", key: "LOCATION", isList: m === "GET" && resourceDepth === 0, method: m };
    }
    if (p.includes("/tariffs") || mod === "tariffs") {
      const after = (p.split("/tariffs")[1] || "").split("/").filter(Boolean);
      const isList = m === "GET" && after.length === 0;
      return { module: "TARIFFS", schema: isList ? "Tariff[]" : "Tariff", key: "TARIFF", isList, method: m };
    }
    if (p.includes("/tokens") || mod === "tokens") {
      if (p.endsWith("/authorize")) {
        return { module: "TOKENS", schema: "Token Authorize / AuthorizationInfo", key: "TOKEN_AUTH", method: m };
      }
      const after = (p.split("/tokens")[1] || "").split("/").filter(Boolean);
      const isList = m === "GET" && after.length === 0;
      return { module: "TOKENS", schema: isList ? "Token[]" : "Token", key: "TOKEN", isList, method: m };
    }
    if (p.includes("/sessions") || mod === "sessions") {
      const after = (p.split("/sessions")[1] || "").split("/").filter(Boolean);
      const isList = m === "GET" && after.length === 0;
      return { module: "SESSIONS", schema: isList ? "Session[]" : "Session", key: "SESSION", isList, method: m };
    }
    if (p.includes("/cdrs") || mod === "cdrs") {
      const after = (p.split("/cdrs")[1] || "").split("/").filter(Boolean);
      const isList = m === "GET" && after.length === 0;
      return { module: "CDRS", schema: isList ? "CDR[]" : "CDR", key: "CDR", isList, method: m };
    }
    if (p.includes("/chargingprofiles") || mod === "chargingprofiles") {
      return { module: "CHARGING_PROFILES", schema: "ChargingProfile", key: "CHARGING_PROFILE", method: m };
    }

    return { module: mod ? mod.toUpperCase() : "OCPI", schema: "OCPI Envelope", key: "GENERIC", method: m };
  }

  function validatePayloadByKey(ctx, key, data, path, { isPatch = false, isList = false } = {}) {
    const runItem = (item, p) => {
      switch (key) {
        case "VERSIONS_LIST": return validateVersionsList(ctx, item, p);
        case "VERSION_DETAILS": return validateVersionDetails(ctx, item, p);
        case "CREDENTIALS": return validateCredentials(ctx, item, p);
        case "LOCATION": return validateLocation(ctx, item, p, isPatch);
        case "EVSE": return validateEvse(ctx, item, p, isPatch);
        case "CONNECTOR": return validateConnector(ctx, item, p, isPatch);
        case "TARIFF": return validateTariff(ctx, item, p, isPatch);
        case "TOKEN": return validateToken(ctx, item, p, isPatch);
        case "TOKEN_AUTH": return validateAuthorizationInfo(ctx, item, p);
        case "SESSION": return validateSession(ctx, item, p, isPatch);
        case "CDR": return validateCdr(ctx, item, p);
        case "CMD_START_SESSION": return validateCommandRequest(ctx, item, p, "START_SESSION");
        case "CMD_STOP_SESSION": return validateCommandRequest(ctx, item, p, "STOP_SESSION");
        case "CMD_RESERVE_NOW": return validateCommandRequest(ctx, item, p, "RESERVE_NOW");
        case "CMD_CANCEL_RESERVATION": return validateCommandRequest(ctx, item, p, "CANCEL_RESERVATION");
        case "CMD_UNLOCK_CONNECTOR": return validateCommandRequest(ctx, item, p, "UNLOCK_CONNECTOR");
        case "COMMAND_CALLBACK": return validateCommandRequest(ctx, item, p, "CALLBACK");
        case "CHARGING_PROFILE": return validateChargingProfileRequest(ctx, item, p);
        default: return;
      }
    };

    if (key === "VERSIONS_LIST") {
      runItem(data, path);
      return;
    }

    if (isList || Array.isArray(data)) {
      if (!Array.isArray(data)) {
        ctx.err(path, `Expected array of ${key} items`);
        return;
      }
      const maxCheck = Math.min(data.length, 25);
      for (let i = 0; i < maxCheck; i += 1) {
        runItem(data[i], `${path}[${i}]`);
      }
      if (data.length > maxCheck) {
        ctx.warn(path, `Validated first ${maxCheck} of ${data.length} items`);
      }
    } else {
      runItem(data, path);
    }
  }

  function checkOcpiHeaders(ctx, headers) {
    if (!isObj(headers)) return;
    const lower = {};
    for (const [k, v] of Object.entries(headers)) {
      lower[String(k).toLowerCase()] = v;
    }
    if (!lower["authorization"]) {
      ctx.warn("headers.Authorization", "Missing Authorization header (Token <base64>)");
    }
    if (!lower["x-request-id"]) {
      ctx.warn("headers.X-Request-ID", "Missing recommended OCPI 2.2.1 X-Request-ID header");
    }
    if (!lower["x-correlation-id"]) {
      ctx.warn("headers.X-Correlation-ID", "Missing recommended OCPI 2.2.1 X-Correlation-ID header");
    }
  }

  /* ------------------------------------------------------------------------ */
  /* PUBLIC API: validateRequest / validateResponse / validateTransaction     */
  /* ------------------------------------------------------------------------ */

  function validateRequest(req, moduleHint) {
    const ctx = createCtx();
    if (!req) {
      return { status: "SKIPPED", schema: "—", errors: [], warnings: [] };
    }
    const det = detectEndpointSchema(req.method, req.url, moduleHint);
    checkOcpiHeaders(ctx, req.headers);

    const hasBodyMethod = ["POST", "PUT", "PATCH"].includes(det.method);
    const body = req.body;
    const isPatch = det.method === "PATCH";

    if (!hasBodyMethod) {
      return {
        status: ctx.errors.length ? "INVALID" : ctx.warnings.length ? "WARN" : "VALID",
        schema: `${det.method} · ${det.schema}`,
        errors: ctx.errors,
        warnings: ctx.warnings,
      };
    }

    if (body === null || body === undefined || body === "") {
      if (det.key !== "TOKEN_AUTH") {
        ctx.err("$", `Expected JSON body for ${det.method} ${det.schema}`);
      }
    } else if (typeof body === "string") {
      try {
        const parsed = JSON.parse(body);
        if (det.key !== "TOKEN_AUTH") {
          validatePayloadByKey(ctx, det.key, parsed, "$", { isPatch });
        }
      } catch {
        ctx.err("$", "Request body is not valid JSON");
      }
    } else if (det.key === "TOKEN_AUTH") {
      if (!isObj(body)) ctx.err("$", "Expected LocationReferences object");
      else if (body.location_id !== undefined) checkString(ctx, body, "location_id", "$", { maxLen: 36 });
    } else {
      validatePayloadByKey(ctx, det.key, body, "$", { isPatch });
    }

    return {
      status: ctx.errors.length ? "INVALID" : ctx.warnings.length ? "WARN" : "VALID",
      schema: `${det.method} · ${det.schema}`,
      errors: ctx.errors,
      warnings: ctx.warnings,
    };
  }

  function validateResponse(req, res, moduleHint) {
    const ctx = createCtx();
    if (!res) {
      return { status: "SKIPPED", schema: "No Response", errors: [], warnings: [] };
    }
    const det = detectEndpointSchema(req?.method, req?.url, moduleHint);
    let body = res.body;
    if (typeof body === "string") {
      try {
        body = JSON.parse(body);
      } catch {
        ctx.err("$", "Response body is not valid JSON");
        return { status: "INVALID", schema: `OCPI Envelope · ${det.schema}`, errors: ctx.errors, warnings: ctx.warnings };
      }
    }

    if (!isObj(body)) {
      ctx.err("$", "OCPI 2.2.1 response must be a JSON envelope object { status_code, timestamp, data? }");
      return { status: "INVALID", schema: `OCPI Envelope · ${det.schema}`, errors: ctx.errors, warnings: ctx.warnings };
    }

    // 1. Validate standard OCPI 2.2.1 response envelope
    checkNumber(ctx, body, "status_code", "$", { required: true, min: 1000, integer: true });
    if (typeof body.status_code === "number" && (body.status_code < 1000 || body.status_code > 4999)) {
      ctx.err("$.status_code", `OCPI status_code ${body.status_code} outside valid range 1000–4999`);
    }
    checkTimestamp(ctx, body, "timestamp", "$", { required: true });
    if (body.status_message !== undefined && body.status_message !== null && typeof body.status_message !== "string") {
      ctx.err("$.status_message", "status_message must be a string");
    }

    // 2. Validate inner data payload when status_code === 1000 and data is present
    if (body.status_code === 1000 && body.data !== undefined && body.data !== null) {
      if (det.module === "COMMANDS" && det.key !== "COMMAND_CALLBACK") {
        validateCommandResponse(ctx, body.data, "$.data");
      } else if (det.module === "CHARGING_PROFILES") {
        if (isObj(body.data) && body.data.result !== undefined) {
          checkString(ctx, body.data, "result", "$.data", {
            required: true,
            enumSet: ENUMS.CHARGING_PROFILE_RESPONSE_TYPE,
            label: "ChargingProfileResponseType",
          });
        }
      } else if (det.method === "GET" || det.key === "CREDENTIALS" || det.key === "TOKEN_AUTH") {
        validatePayloadByKey(ctx, det.key, body.data, "$.data", { isList: Boolean(det.isList) });
      }
    }

    return {
      status: ctx.errors.length ? "INVALID" : ctx.warnings.length ? "WARN" : "VALID",
      schema: `OCPI Envelope · ${det.schema}`,
      errors: ctx.errors,
      warnings: ctx.warnings,
    };
  }

  function validateTransaction(tx) {
    const request = validateRequest(tx?.request, tx?.module);
    const response = validateResponse(tx?.request, tx?.response, tx?.module);
    const totalErrors = request.errors.length + response.errors.length;
    const totalWarnings = request.warnings.length + response.warnings.length;
    const overall = totalErrors > 0 ? "INVALID" : totalWarnings > 0 ? "WARN" : "VALID";
    return { overall, totalErrors, totalWarnings, request, response };
  }

  return {
    ENUMS,
    detectEndpointSchema,
    validateRequest,
    validateResponse,
    validateTransaction,
  };
});
