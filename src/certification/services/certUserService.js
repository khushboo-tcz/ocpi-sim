const mongoose = require("mongoose");
const CertUser = require("../models/CertUser");
const { CERT_ROLES } = require("../models/CertUser");
const { hashPassword, formatCertUser } = require("./certAuthService");

async function listCertUsers() {
  const docs = await CertUser.find().sort({ createdAt: -1 }).lean();
  return docs.map(formatCertUser);
}

async function getCertUserById(id) {
  if (!mongoose.isValidObjectId(id)) return null;
  const doc = await CertUser.findById(id).lean();
  return doc ? formatCertUser(doc) : null;
}

async function createCertUser({ username, email, displayName, password, role, createdBy }) {
  const cleanUser = String(username || "").trim().toLowerCase();
  if (!/^[a-z0-9._-]{3,64}$/.test(cleanUser)) {
    throw new Error(
      "Username must be 3–64 characters and contain only letters, numbers, dots, hyphens, or underscores."
    );
  }
  if (!password || String(password).length < 8) {
    throw new Error("Password must be at least 8 characters long.");
  }
  const cleanRole = CERT_ROLES.includes(role) ? role : "CERT_ENGINEER";
  const existing = await CertUser.findOne({ username: cleanUser }).lean();
  if (existing) {
    throw new Error(`Certification user "${cleanUser}" already exists.`);
  }

  const doc = await CertUser.create({
    username: cleanUser,
    email: String(email || "").trim().toLowerCase(),
    displayName: String(displayName || cleanUser).trim(),
    passwordHash: hashPassword(password),
    role: cleanRole,
    isActive: true,
    createdBy: createdBy || "SUPER_ADMIN",
  });

  return formatCertUser(doc);
}

async function updateCertUser(id, patch = {}) {
  if (!mongoose.isValidObjectId(id)) throw new Error("Invalid user ID.");
  const doc = await CertUser.findById(id);
  if (!doc) throw new Error("Certification user not found.");

  if (patch.displayName !== undefined) doc.displayName = String(patch.displayName).trim();
  if (patch.email !== undefined) doc.email = String(patch.email).trim().toLowerCase();
  if (patch.role !== undefined) {
    if (!CERT_ROLES.includes(patch.role)) throw new Error("Invalid certification role.");
    doc.role = patch.role;
  }
  if (patch.isActive !== undefined) doc.isActive = Boolean(patch.isActive);
  if (patch.password) {
    if (String(patch.password).length < 8) {
      throw new Error("Password must be at least 8 characters long.");
    }
    doc.passwordHash = hashPassword(patch.password);
  }

  await doc.save();
  return formatCertUser(doc);
}

async function deleteCertUser(id) {
  if (!mongoose.isValidObjectId(id)) throw new Error("Invalid user ID.");
  const deleted = await CertUser.findByIdAndDelete(id).lean();
  if (!deleted) throw new Error("Certification user not found.");
  return formatCertUser(deleted);
}

module.exports = {
  listCertUsers,
  getCertUserById,
  createCertUser,
  updateCertUser,
  deleteCertUser,
};
