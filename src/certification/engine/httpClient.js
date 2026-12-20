const crypto = require("node:crypto");
const axios = require("axios");
const { maskHeaders, maskObject } = require("../utils/maskingUtil");

function encodeOcpiToken(token, encoding = "BASE64") {
  if (!token) return "";
  if (encoding === "RAW") return String(token);
  return Buffer.from(String(token), "utf8").toString("base64");
}

function buildAuthHeader(token, { scheme = "Token", encoding = "BASE64" } = {}) {
  if (!token) return null;
  return `${scheme} ${encodeOcpiToken(token, encoding)}`;
}

function buildOcpiHeaders({
  token = null,
  authScheme = "Token",
  tokenHeaderEncoding = "BASE64",
  includeTracing = true,
  requestId = null,
  correlationId = null,
  routingHeaders = null,
  customHeaderName = "",
  customHeaderValue = "",
  contentType = "application/json",
  omitAuthorization = false,
  rawAuthorization = null,
} = {}) {
  const headers = {
    Accept: "application/json",
  };

  if (contentType) {
    headers["Content-Type"] = contentType;
  }

  if (!omitAuthorization) {
    if (rawAuthorization) {
      headers["Authorization"] = rawAuthorization;
    } else if (token) {
      headers["Authorization"] = buildAuthHeader(token, {
        scheme: authScheme,
        encoding: tokenHeaderEncoding,
      });
    }
  }

  if (includeTracing) {
    headers["X-Request-ID"] = requestId || crypto.randomUUID();
    headers["X-Correlation-ID"] = correlationId || crypto.randomUUID();
  }

  if (routingHeaders && typeof routingHeaders === "object") {
    for (const [k, v] of Object.entries(routingHeaders)) {
      if (v) headers[k] = v;
    }
  }

  if (customHeaderName && customHeaderValue) {
    headers[customHeaderName] = customHeaderValue;
  }

  return headers;
}

/**
 * Execute an HTTP call without throwing on 4xx/5xx statuses.
 * Returns normalized request/response evidence (with masked headers & body copies).
 */
async function executeHttpRequest({
  method = "GET",
  url,
  headers = {},
  data = undefined,
  rawBody = undefined,
  timeoutMs = 15000,
}) {
  const reqMethod = String(method || "GET").toUpperCase();
  const startedAt = Date.now();
  const payloadToSend = rawBody !== undefined ? rawBody : data;

  try {
    const res = await axios.request({
      method: reqMethod,
      url,
      headers,
      data: ["GET", "HEAD"].includes(reqMethod) ? undefined : payloadToSend,
      timeout: timeoutMs,
      validateStatus: () => true,
      maxRedirects: 3,
      transformResponse: [
        (raw) => {
          if (typeof raw !== "string") return raw;
          if (!raw.trim()) return null;
          try {
            return JSON.parse(raw);
          } catch {
            return raw;
          }
        },
      ],
    });

    const durationMs = Date.now() - startedAt;
    const body = res.data;
    const ocpiStatus =
      body && typeof body === "object" && typeof body.status_code === "number"
        ? body.status_code
        : null;
    const ocpiStatusMessage =
      body && typeof body === "object" && typeof body.status_message === "string"
        ? body.status_message
        : null;

    return {
      ok: true,
      networkError: null,
      durationMs,
      request: {
        method: reqMethod,
        url,
        headers: maskHeaders(headers),
        body: maskObject(rawBody !== undefined ? rawBody : (data ?? null)),
      },
      response: {
        httpStatus: res.status,
        ocpiStatus,
        ocpiStatusMessage,
        headers: maskHeaders(res.headers || {}),
        rawHeaders: res.headers || {},
        body: body ?? null,
      },
    };
  } catch (err) {
    const durationMs = Date.now() - startedAt;
    return {
      ok: false,
      networkError: err.code || err.message || "NETWORK_ERROR",
      errorMessage: err.message || "Request failed before receiving an HTTP response.",
      durationMs,
      request: {
        method: reqMethod,
        url,
        headers: maskHeaders(headers),
        body: maskObject(rawBody !== undefined ? rawBody : (data ?? null)),
      },
      response: {
        httpStatus: null,
        ocpiStatus: null,
        ocpiStatusMessage: err.message || "Network / Timeout Error",
        headers: {},
        rawHeaders: {},
        body: null,
      },
    };
  }
}

module.exports = {
  encodeOcpiToken,
  buildAuthHeader,
  buildOcpiHeaders,
  executeHttpRequest,
};
