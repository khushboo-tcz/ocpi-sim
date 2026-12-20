const crypto = require("node:crypto");

const ALGO = "aes-256-gcm";
const PREFIX = "enc:v1:";

let cachedKey = null;
let warnedMissingKey = false;

function getEncryptionKey() {
  if (cachedKey) return cachedKey;

  const envKey = process.env.CERT_ENCRYPTION_KEY;
  if (envKey && envKey.trim()) {
    const trimmed = envKey.trim();
    if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
      cachedKey = Buffer.from(trimmed, "hex");
    } else {
      cachedKey = crypto.createHash("sha256").update(trimmed).digest();
    }
    return cachedKey;
  }

  if (process.env.NODE_ENV === "production") {
    throw new Error(
      "CERT_ENCRYPTION_KEY must be set in production to encrypt client OCPI credentials."
    );
  }

  if (!warnedMissingKey) {
    warnedMissingKey = true;
    console.warn(
      "[Certification][Crypto] CERT_ENCRYPTION_KEY is not set; using a development fallback key. Set CERT_ENCRYPTION_KEY in .env before production deployment."
    );
  }

  const devSeed =
    process.env.MONGODB_URI ||
    process.env.OCPI_BASE_URL ||
    "ocpi-certification-dev-fallback-seed-v1";
  cachedKey = crypto
    .createHash("sha256")
    .update(`cert-aes-v1:${devSeed}`)
    .digest();
  return cachedKey;
}

function isEncrypted(value) {
  return typeof value === "string" && value.startsWith(PREFIX);
}

function encryptSecret(plaintext) {
  if (plaintext === null || plaintext === undefined || plaintext === "") {
    return null;
  }
  const str = String(plaintext);
  if (isEncrypted(str)) return str;

  const key = getEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv(ALGO, key, iv);
  const encrypted = Buffer.concat([cipher.update(str, "utf8"), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return `${PREFIX}${iv.toString("base64url")}:${authTag.toString("base64url")}:${encrypted.toString("base64url")}`;
}

function decryptSecret(ciphertext) {
  if (ciphertext === null || ciphertext === undefined || ciphertext === "") {
    return null;
  }
  const str = String(ciphertext);
  if (!isEncrypted(str)) return str;

  const parts = str.slice(PREFIX.length).split(":");
  if (parts.length !== 3) {
    throw new Error("Invalid encrypted secret format.");
  }

  const [ivB64, tagB64, dataB64] = parts;
  const key = getEncryptionKey();
  const iv = Buffer.from(ivB64, "base64url");
  const authTag = Buffer.from(tagB64, "base64url");
  const data = Buffer.from(dataB64, "base64url");

  const decipher = crypto.createDecipheriv(ALGO, key, iv);
  decipher.setAuthTag(authTag);
  const decrypted = Buffer.concat([decipher.update(data), decipher.final()]);
  return decrypted.toString("utf8");
}

function safeDecryptSecret(ciphertext) {
  try {
    return decryptSecret(ciphertext);
  } catch {
    return null;
  }
}

module.exports = {
  isEncrypted,
  encryptSecret,
  decryptSecret,
  safeDecryptSecret,
};
