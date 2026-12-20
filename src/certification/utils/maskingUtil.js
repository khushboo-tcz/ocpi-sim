const SENSITIVE_HEADER_RE =
  /^(authorization|proxy-authorization|x-api-key|x-auth-token|x-ocpi-token|cookie|set-cookie)$/i;

const SENSITIVE_BODY_KEY_RE =
  /^(password|passwordHash|secret|client_secret|private_key|apiKey|api_key|tokenA|tokenB|tokenC|authToken|auth_token|credentials_token|access_token|refresh_token)$/i;

const SAFE_TEXT_KEY_RE =
  /^(status_message|message|text|description|error|reason|detail|summary|title|remarks|rootCause|recommendation|impact|violatedSpec|retestSteps)$/i;

function maskTokenPreview(value) {
  if (!value || typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (trimmed.length <= 6) return "••••••";
  if (trimmed.length <= 10) return `${trimmed.slice(0, 2)}••••${trimmed.slice(-2)}`;
  return `${trimmed.slice(0, 4)}••••${trimmed.slice(-4)}`;
}

function maskAuthorizationValue(headerVal) {
  if (!headerVal || typeof headerVal !== "string") return "[REDACTED]";
  const parts = headerVal.trim().split(/\s+/);
  if (parts.length >= 2) {
    const scheme = parts[0];
    return `${scheme} [REDACTED]`;
  }
  return "[REDACTED]";
}

function maskHeaders(headers = {}) {
  if (!headers || typeof headers !== "object") return {};
  const out = {};
  for (const [k, v] of Object.entries(headers)) {
    if (SENSITIVE_HEADER_RE.test(k)) {
      out[k] = /^authorization$/i.test(k)
        ? maskAuthorizationValue(String(v || ""))
        : "[REDACTED]";
    } else {
      out[k] = v;
    }
  }
  return out;
}

function maskObject(value, depth = 0) {
  if (value === null || value === undefined || depth > 12) return value;
  if (Array.isArray(value)) {
    return value.map((item) => maskObject(item, depth + 1));
  }
  if (typeof value !== "object") return value;

  const out = {};
  for (const [key, val] of Object.entries(value)) {
    if (SAFE_TEXT_KEY_RE.test(key)) {
      out[key] = val;
      continue;
    }

    if (SENSITIVE_BODY_KEY_RE.test(key)) {
      out[key] = typeof val === "string" && val ? "[REDACTED]" : val;
      continue;
    }

    // Mask string "token" field (e.g. OCPI Credentials.token), but keep OCPI Token objects intact
    if (/^token$/i.test(key) && typeof val === "string") {
      out[key] = val ? "[REDACTED]" : val;
      continue;
    }

    if (typeof val === "string" && val.startsWith("enc:v1:")) {
      out[key] = "[ENCRYPTED]";
      continue;
    }

    out[key] = maskObject(val, depth + 1);
  }
  return out;
}

function sanitizeProjectAuthForClient(authConfig = {}) {
  if (!authConfig || typeof authConfig !== "object") return {};
  return {
    authScheme: authConfig.authScheme || "Token",
    tokenHeaderEncoding: authConfig.tokenHeaderEncoding || "BASE64",
    hasTokenA: Boolean(authConfig.tokenAEncrypted),
    tokenAPreview: authConfig.tokenAPreview || null,
    hasTokenB: Boolean(authConfig.tokenBEncrypted),
    tokenBPreview: authConfig.tokenBPreview || null,
    hasTokenC: Boolean(authConfig.tokenCEncrypted),
    tokenCPreview: authConfig.tokenCPreview || null,
    hasCustomHeaderValue: Boolean(authConfig.customHeaderValueEncrypted),
    customHeaderName: authConfig.customHeaderName || null,
  };
}

module.exports = {
  maskTokenPreview,
  maskAuthorizationValue,
  maskHeaders,
  maskObject,
  sanitizeProjectAuthForClient,
};
