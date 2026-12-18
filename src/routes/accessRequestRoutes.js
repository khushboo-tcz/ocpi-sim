const express = require("express");
const mongoose = require("mongoose");
const AccessRequest = require("../models/AccessRequest");
const { getConnectionStatus } = require("../db/connection");
const {
  normalizeEmail,
  normalizePhone,
  validateChannelTarget,
  sendOtp,
  verifyOtp,
  verifyVerificationToken,
} = require("../services/otpService");
const { extractClientIp } = require("../services/userActivityService");

const VALID_ROLES = new Set(["CPO", "EMSP", "BOTH", "QA_DEVELOPER", "OTHER"]);
const VALID_STATUSES = new Set(["PENDING", "APPROVED", "REJECTED"]);

// In-memory fallback if MongoDB is disconnected
const memoryAccessRequests = [];

function formatRequest(doc) {
  return {
    id: String(doc._id || doc.id),
    fullName: doc.fullName,
    email: doc.email,
    phone: doc.phone,
    organization: doc.organization || "",
    intendedRole: doc.intendedRole || "BOTH",
    useCase: doc.useCase || "",
    emailVerified: Boolean(doc.emailVerified),
    phoneVerified: Boolean(doc.phoneVerified),
    status: doc.status || "PENDING",
    createdUsername: doc.createdUsername || "",
    adminNotes: doc.adminNotes || "",
    reviewedBy: doc.reviewedBy || null,
    reviewedAt: doc.reviewedAt || null,
    ipAddress: doc.ipAddress || "",
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

/* -------------------------------------------------------------------------- */
/* PUBLIC ROUTER (Mounted at /api/public/access-requests before auth)         */
/* -------------------------------------------------------------------------- */
const publicAccessRequestRouter = express.Router();

function isOtpEnabled() {
  return String(process.env.ENABLE_ACCESS_REQUEST_OTP || "false").trim().toLowerCase() === "true";
}

// GET /api/public/access-requests/config
publicAccessRequestRouter.get("/config", (req, res) => {
  return res.json({
    success: true,
    otpEnabled: isOtpEnabled(),
  });
});

// POST /api/public/access-requests/otp/send
publicAccessRequestRouter.post("/otp/send", async (req, res) => {
  try {
    const channel = String(req.body?.channel || "").trim().toLowerCase();
    const target = req.body?.target;
    const result = await sendOtp(channel, target);
    if (!result.ok) {
      return res.status(result.status || 400).json({ success: false, error: result.error });
    }
    return res.json({
      success: true,
      channel: result.channel,
      target: result.target,
      expiresInSeconds: result.expiresInSeconds,
      deliveryMode: result.deliveryMode,
      ...(result.devOtp ? { devOtp: result.devOtp } : {}),
      message:
        result.deliveryMode === "DEMO_PREVIEW"
          ? `OTP generated for ${result.target} (Preview mode — configure SMTP/SMS in .env for live delivery).`
          : `Verification OTP sent to ${result.target}.`,
    });
  } catch (err) {
    return res.status(500).json({ success: false, error: "Failed to send OTP: " + err.message });
  }
});

// POST /api/public/access-requests/otp/verify
publicAccessRequestRouter.post("/otp/verify", (req, res) => {
  try {
    const channel = String(req.body?.channel || "").trim().toLowerCase();
    const target = req.body?.target;
    const otp = req.body?.otp;
    const result = verifyOtp(channel, target, otp);
    if (!result.ok) {
      return res.status(result.status || 400).json({ success: false, error: result.error });
    }
    return res.json({
      success: true,
      channel: result.channel,
      target: result.target,
      verificationToken: result.verificationToken,
      message: `${channel === "email" ? "Email" : "Phone number"} verified successfully.`,
    });
  } catch (err) {
    return res.status(500).json({ success: false, error: "Failed to verify OTP: " + err.message });
  }
});

// POST /api/public/access-requests
publicAccessRequestRouter.post("/", async (req, res) => {
  try {
    const fullName = String(req.body?.fullName || "").trim();
    const rawEmail = req.body?.email;
    const rawPhone = req.body?.phone;
    const organization = String(req.body?.organization || "").trim().slice(0, 140);
    const intendedRoleRaw = String(req.body?.intendedRole || "BOTH").trim().toUpperCase();
    const useCase = String(req.body?.useCase || "").trim().slice(0, 1500);
    const emailVerificationToken = String(req.body?.emailVerificationToken || "").trim();
    const phoneVerificationToken = String(req.body?.phoneVerificationToken || "").trim();

    if (!fullName || fullName.length < 2) {
      return res.status(400).json({ success: false, error: "Full name is required (at least 2 characters)." });
    }

    const emailCheck = validateChannelTarget("email", rawEmail);
    if (!emailCheck.ok) {
      return res.status(400).json({ success: false, error: emailCheck.error });
    }
    const phoneCheck = validateChannelTarget("phone", rawPhone);
    if (!phoneCheck.ok) {
      return res.status(400).json({ success: false, error: phoneCheck.error });
    }

    const email = normalizeEmail(emailCheck.target);
    const phone = normalizePhone(phoneCheck.target);
    const otpRequired = isOtpEnabled();

    if (otpRequired) {
      if (!verifyVerificationToken(emailVerificationToken, "email", email)) {
        return res.status(400).json({
          success: false,
          error: "Email OTP verification is required before submitting your request.",
        });
      }
      if (!verifyVerificationToken(phoneVerificationToken, "phone", phone)) {
        return res.status(400).json({
          success: false,
          error: "Phone OTP verification is required before submitting your request.",
        });
      }
    }

    const intendedRole = VALID_ROLES.has(intendedRoleRaw) ? intendedRoleRaw : "BOTH";
    const ipAddress = extractClientIp(req);

    if (getConnectionStatus() !== "CONNECTED") {
      const memDoc = {
        id: `req-${Date.now()}`,
        fullName: fullName.slice(0, 120),
        email,
        phone,
        organization,
        intendedRole,
        useCase,
        emailVerified: otpRequired,
        phoneVerified: otpRequired,
        status: "PENDING",
        createdUsername: "",
        adminNotes: "",
        ipAddress,
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      memoryAccessRequests.unshift(memDoc);
      return res.status(201).json({
        success: true,
        message: "Access request submitted! Our developer team will review it and share your simulator credentials.",
        request: formatRequest(memDoc),
      });
    }

    const doc = await AccessRequest.create({
      fullName: fullName.slice(0, 120),
      email,
      phone,
      organization,
      intendedRole,
      useCase,
      emailVerified: otpRequired,
      phoneVerified: otpRequired,
      status: "PENDING",
      ipAddress,
    });

    return res.status(201).json({
      success: true,
      message: "Access request submitted! Our developer team will review it and share your simulator credentials.",
      request: formatRequest(doc),
    });
  } catch (err) {
    return res.status(500).json({ success: false, error: "Failed to submit access request: " + err.message });
  }
});

/* -------------------------------------------------------------------------- */
/* SUPER ADMIN ROUTER (Mounted at /api/admin/access-requests after auth)      */
/* -------------------------------------------------------------------------- */
const adminAccessRequestRouter = express.Router();

adminAccessRequestRouter.use((req, res, next) => {
  if (!req.user || !req.user.isSuperAdmin) {
    return res.status(403).json({
      success: false,
      error: "Forbidden: Super Admin access required.",
    });
  }
  return next();
});

// GET /api/admin/access-requests
adminAccessRequestRouter.get("/", async (req, res) => {
  try {
    if (getConnectionStatus() !== "CONNECTED") {
      return res.json({
        success: true,
        source: "MEMORY",
        counts: {
          total: memoryAccessRequests.length,
          pending: memoryAccessRequests.filter((r) => r.status === "PENDING").length,
          approved: memoryAccessRequests.filter((r) => r.status === "APPROVED").length,
          rejected: memoryAccessRequests.filter((r) => r.status === "REJECTED").length,
        },
        requests: memoryAccessRequests.map(formatRequest),
      });
    }

    const statusFilter = req.query.status ? String(req.query.status).toUpperCase() : "ALL";
    const query = statusFilter !== "ALL" && VALID_STATUSES.has(statusFilter) ? { status: statusFilter } : {};

    const [docs, total, pending, approved, rejected] = await Promise.all([
      AccessRequest.find(query).sort({ createdAt: -1 }).lean(),
      AccessRequest.countDocuments({}),
      AccessRequest.countDocuments({ status: "PENDING" }),
      AccessRequest.countDocuments({ status: "APPROVED" }),
      AccessRequest.countDocuments({ status: "REJECTED" }),
    ]);

    return res.json({
      success: true,
      source: "MONGODB",
      counts: { total, pending, approved, rejected },
      requests: docs.map(formatRequest),
    });
  } catch (err) {
    return res.status(500).json({ success: false, error: "Failed to load access requests: " + err.message });
  }
});

// PATCH /api/admin/access-requests/:id
adminAccessRequestRouter.patch("/:id", async (req, res) => {
  try {
    const { id } = req.params;
    const statusRaw = req.body?.status ? String(req.body.status).toUpperCase() : null;
    const adminNotes = req.body?.adminNotes !== undefined ? String(req.body.adminNotes).trim().slice(0, 1000) : undefined;
    const createdUsername = req.body?.createdUsername !== undefined ? String(req.body.createdUsername).trim().slice(0, 64) : undefined;

    if (statusRaw && !VALID_STATUSES.has(statusRaw)) {
      return res.status(400).json({ success: false, error: "Invalid status. Must be PENDING, APPROVED, or REJECTED." });
    }

    if (getConnectionStatus() !== "CONNECTED") {
      const mem = memoryAccessRequests.find((r) => r.id === id);
      if (!mem) return res.status(404).json({ success: false, error: "Access request not found." });
      if (statusRaw) mem.status = statusRaw;
      if (adminNotes !== undefined) mem.adminNotes = adminNotes;
      if (createdUsername !== undefined) mem.createdUsername = createdUsername;
      mem.reviewedBy = req.user.displayName || req.user.username;
      mem.reviewedAt = new Date();
      return res.json({ success: true, request: formatRequest(mem) });
    }

    if (!mongoose.isValidObjectId(id)) {
      return res.status(400).json({ success: false, error: "Invalid request ID." });
    }
    const doc = await AccessRequest.findById(id);
    if (!doc) {
      return res.status(404).json({ success: false, error: "Access request not found." });
    }
    if (statusRaw) doc.status = statusRaw;
    if (adminNotes !== undefined) doc.adminNotes = adminNotes;
    if (createdUsername !== undefined) doc.createdUsername = createdUsername;
    doc.reviewedBy = req.user.displayName || req.user.username || "Super Admin";
    doc.reviewedAt = new Date();
    await doc.save();

    return res.json({
      success: true,
      message: `Access request marked as ${doc.status}.`,
      request: formatRequest(doc),
    });
  } catch (err) {
    return res.status(500).json({ success: false, error: "Failed to update access request: " + err.message });
  }
});

// DELETE /api/admin/access-requests/:id
adminAccessRequestRouter.delete("/:id", async (req, res) => {
  try {
    const { id } = req.params;
    if (getConnectionStatus() !== "CONNECTED") {
      const idx = memoryAccessRequests.findIndex((r) => r.id === id);
      if (idx === -1) return res.status(404).json({ success: false, error: "Access request not found." });
      memoryAccessRequests.splice(idx, 1);
      return res.json({ success: true, message: "Access request deleted." });
    }
    if (!mongoose.isValidObjectId(id)) {
      return res.status(400).json({ success: false, error: "Invalid request ID." });
    }
    const deleted = await AccessRequest.findByIdAndDelete(id);
    if (!deleted) {
      return res.status(404).json({ success: false, error: "Access request not found." });
    }
    return res.json({ success: true, message: "Access request deleted." });
  } catch (err) {
    return res.status(500).json({ success: false, error: "Failed to delete access request: " + err.message });
  }
});

module.exports = {
  publicAccessRequestRouter,
  adminAccessRequestRouter,
};
