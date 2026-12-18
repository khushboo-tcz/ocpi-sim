const crypto = require("node:crypto");
const axios = require("axios");

const OTP_SECRET = process.env.OTP_SECRET || "ocpi-sim-2027-otp-verification-secret-v1";
const OTP_TTL_MS = 10 * 60 * 1000; // 10 minutes
const VERIFY_TOKEN_TTL_MS = 30 * 60 * 1000; // 30 minutes to complete form after OTP verify
const RESEND_COOLDOWN_MS = 25 * 1000; // 25 seconds
const MAX_ATTEMPTS = 5;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const PHONE_RE = /^\+?[1-9]\d{7,14}$/;

// In-memory OTP store keyed by `${channel}:${normalizedTarget}`
const otpStore = new Map();

function normalizeEmail(raw) {
  return String(raw || "").trim().toLowerCase();
}

function normalizePhone(raw) {
  const cleaned = String(raw || "").trim().replace(/[\s\-().]/g, "");
  return cleaned;
}

function validateChannelTarget(channel, rawTarget) {
  if (channel === "email") {
    const email = normalizeEmail(rawTarget);
    if (!EMAIL_RE.test(email)) {
      return { ok: false, error: "Please enter a valid email address (e.g. name@company.com)." };
    }
    return { ok: true, target: email };
  }
  if (channel === "phone") {
    const phone = normalizePhone(rawTarget);
    if (!PHONE_RE.test(phone)) {
      return {
        ok: false,
        error: "Please enter a valid phone number with country code (e.g. +919876543210, 8–15 digits).",
      };
    }
    return { ok: true, target: phone };
  }
  return { ok: false, error: "Invalid verification channel. Use 'email' or 'phone'." };
}

function hashOtp(channel, target, otp) {
  return crypto
    .createHmac("sha256", OTP_SECRET)
    .update(`${channel}:${target}:${otp}`)
    .digest("hex");
}

function createVerificationToken(channel, target) {
  const payload = {
    channel,
    target,
    verifiedAt: Date.now(),
    exp: Date.now() + VERIFY_TOKEN_TTL_MS,
  };
  const encoded = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const sig = crypto.createHmac("sha256", OTP_SECRET).update(encoded).digest("base64url");
  return `${encoded}.${sig}`;
}

function verifyVerificationToken(token, expectedChannel, expectedTarget) {
  if (!token || typeof token !== "string" || !token.includes(".")) return false;
  const [encoded, sig] = token.split(".");
  if (!encoded || !sig) return false;
  const expectedSig = crypto.createHmac("sha256", OTP_SECRET).update(encoded).digest("base64url");
  const aBuf = Buffer.from(sig);
  const bBuf = Buffer.from(expectedSig);
  if (aBuf.length !== bBuf.length || !crypto.timingSafeEqual(aBuf, bBuf)) return false;

  try {
    const payload = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
    if (!payload || !payload.exp || Date.now() > payload.exp) return false;
    if (payload.channel !== expectedChannel) return false;
    const normExpected = expectedChannel === "email" ? normalizeEmail(expectedTarget) : normalizePhone(expectedTarget);
    return payload.target === normExpected;
  } catch {
    return false;
  }
}

async function deliverEmailOtp(email, otp) {
  // 1. Optional custom Email Webhook (e.g. Resend / SendGrid / Zapier / internal mailer)
  if (process.env.EMAIL_WEBHOOK_URL) {
    await axios.post(
      process.env.EMAIL_WEBHOOK_URL,
      {
        to: email,
        subject: "ChargeRoam OCPI Simulator — Email Verification OTP",
        text: `Your ChargeRoam OCPI Simulator email verification OTP is: ${otp}. It expires in 10 minutes.`,
        otp,
      },
      {
        headers: process.env.EMAIL_WEBHOOK_AUTH ? { Authorization: process.env.EMAIL_WEBHOOK_AUTH } : {},
        timeout: 10000,
      }
    );
    return { deliveryMode: "WEBHOOK" };
  }

  // 2. Optional SMTP via nodemailer (if installed & configured in .env)
  if (process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS) {
    try {
      const nodemailer = require("nodemailer");
      const transporter = nodemailer.createTransport({
        host: process.env.SMTP_HOST,
        port: Number(process.env.SMTP_PORT || 587),
        secure: String(process.env.SMTP_SECURE || "false").toLowerCase() === "true",
        auth: {
          user: process.env.SMTP_USER,
          pass: process.env.SMTP_PASS,
        },
      });
      await transporter.sendMail({
        from: process.env.SMTP_FROM || process.env.SMTP_USER,
        to: email,
        subject: "ChargeRoam OCPI Simulator — Email Verification OTP",
        text: `Your ChargeRoam OCPI Simulator verification code is ${otp}. Valid for 10 minutes.`,
        html: `<div style="font-family:Inter,sans-serif;padding:20px;"><h2>ChargeRoam OCPI 2.2.1 Simulator</h2><p>Your email verification OTP is:</p><div style="font-size:28px;font-weight:800;letter-spacing:6px;color:#2563eb;margin:12px 0;">${otp}</div><p style="color:#64748b;font-size:13px;">This code expires in 10 minutes.</p></div>`,
      });
      return { deliveryMode: "SMTP" };
    } catch (err) {
      console.warn("[OTP] SMTP delivery failed, falling back to console/preview:", err.message);
    }
  }

  // 3. Safe Dev / Preview fallback when SMTP is not configured
  console.log(`[OTP][EMAIL] Verification OTP for ${email}: ${otp}`);
  return { deliveryMode: "DEMO_PREVIEW", devOtp: otp };
}

async function deliverPhoneOtp(phone, otp) {
  // 1. Twilio REST API (if configured in .env)
  if (process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN && process.env.TWILIO_FROM_NUMBER) {
    const sid = process.env.TWILIO_ACCOUNT_SID;
    const auth = Buffer.from(`${sid}:${process.env.TWILIO_AUTH_TOKEN}`).toString("base64");
    const params = new URLSearchParams();
    params.set("To", phone);
    params.set("From", process.env.TWILIO_FROM_NUMBER);
    params.set("Body", `Your ChargeRoam OCPI Simulator verification OTP is ${otp}. Valid for 10 minutes.`);
    await axios.post(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, params.toString(), {
      headers: {
        Authorization: `Basic ${auth}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      timeout: 10000,
    });
    return { deliveryMode: "TWILIO_SMS" };
  }

  // 2. Optional custom SMS Webhook (MSG91 / Fast2SMS / internal SMS gateway)
  if (process.env.SMS_WEBHOOK_URL) {
    await axios.post(
      process.env.SMS_WEBHOOK_URL,
      {
        to: phone,
        message: `Your ChargeRoam OCPI Simulator verification OTP is ${otp}. Valid for 10 minutes.`,
        otp,
      },
      {
        headers: process.env.SMS_WEBHOOK_AUTH ? { Authorization: process.env.SMS_WEBHOOK_AUTH } : {},
        timeout: 10000,
      }
    );
    return { deliveryMode: "SMS_WEBHOOK" };
  }

  // 3. Safe Dev / Preview fallback when SMS gateway is not configured
  console.log(`[OTP][PHONE] Verification OTP for ${phone}: ${otp}`);
  return { deliveryMode: "DEMO_PREVIEW", devOtp: otp };
}

async function sendOtp(channel, rawTarget) {
  const checked = validateChannelTarget(channel, rawTarget);
  if (!checked.ok) return { ok: false, status: 400, error: checked.error };

  const target = checked.target;
  const key = `${channel}:${target}`;
  const existing = otpStore.get(key);
  if (existing && Date.now() - existing.sentAt < RESEND_COOLDOWN_MS) {
    const waitSec = Math.ceil((RESEND_COOLDOWN_MS - (Date.now() - existing.sentAt)) / 1000);
    return { ok: false, status: 429, error: `Please wait ${waitSec}s before requesting another OTP.` };
  }

  const otp = String(crypto.randomInt(100000, 1000000));
  const record = {
    hash: hashOtp(channel, target, otp),
    expiresAt: Date.now() + OTP_TTL_MS,
    sentAt: Date.now(),
    attempts: 0,
  };
  otpStore.set(key, record);

  const delivery = channel === "email"
    ? await deliverEmailOtp(target, otp)
    : await deliverPhoneOtp(target, otp);

  return {
    ok: true,
    channel,
    target,
    expiresInSeconds: Math.floor(OTP_TTL_MS / 1000),
    deliveryMode: delivery.deliveryMode,
    ...(delivery.devOtp ? { devOtp: delivery.devOtp } : {}),
  };
}

function verifyOtp(channel, rawTarget, rawOtp) {
  const checked = validateChannelTarget(channel, rawTarget);
  if (!checked.ok) return { ok: false, status: 400, error: checked.error };

  const otp = String(rawOtp || "").trim();
  if (!/^\d{6}$/.test(otp)) {
    return { ok: false, status: 400, error: "Please enter the 6-digit OTP code." };
  }

  const target = checked.target;
  const key = `${channel}:${target}`;
  const record = otpStore.get(key);
  if (!record) {
    return { ok: false, status: 400, error: "No active OTP found. Please click Send OTP first." };
  }
  if (Date.now() > record.expiresAt) {
    otpStore.delete(key);
    return { ok: false, status: 400, error: "OTP has expired. Please request a new one." };
  }
  if (record.attempts >= MAX_ATTEMPTS) {
    otpStore.delete(key);
    return { ok: false, status: 429, error: "Too many failed attempts. Please request a new OTP." };
  }

  record.attempts += 1;
  const candidateHash = hashOtp(channel, target, otp);
  const aBuf = Buffer.from(candidateHash);
  const bBuf = Buffer.from(record.hash);
  if (aBuf.length !== bBuf.length || !crypto.timingSafeEqual(aBuf, bBuf)) {
    return {
      ok: false,
      status: 400,
      error: `Incorrect OTP (${MAX_ATTEMPTS - record.attempts} attempt${MAX_ATTEMPTS - record.attempts === 1 ? "" : "s"} remaining).`,
    };
  }

  otpStore.delete(key);
  const verificationToken = createVerificationToken(channel, target);
  return {
    ok: true,
    channel,
    target,
    verificationToken,
  };
}

module.exports = {
  normalizeEmail,
  normalizePhone,
  validateChannelTarget,
  sendOtp,
  verifyOtp,
  verifyVerificationToken,
};
