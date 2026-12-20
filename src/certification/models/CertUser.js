const { mongoose } = require("../../db/connection");

const CERT_ROLES = ["SUPER_ADMIN", "CERT_ADMIN", "CERT_ENGINEER", "AUDITOR"];

const certUserSchema = new mongoose.Schema(
  {
    username: {
      type: String,
      required: true,
      unique: true,
      trim: true,
      lowercase: true,
      minlength: 3,
      maxlength: 64,
    },
    email: {
      type: String,
      trim: true,
      lowercase: true,
      default: "",
      maxlength: 120,
    },
    displayName: {
      type: String,
      trim: true,
      default: "",
      maxlength: 120,
    },
    passwordHash: {
      type: String,
      required: true,
    },
    role: {
      type: String,
      enum: CERT_ROLES,
      default: "CERT_ENGINEER",
      required: true,
      index: true,
    },
    isActive: {
      type: Boolean,
      default: true,
      index: true,
    },
    lastLoginAt: {
      type: Date,
      default: null,
    },
    createdBy: {
      type: String,
      default: "SUPER_ADMIN",
    },
  },
  {
    collection: "ocpi_certification_users",
    timestamps: true,
  }
);

certUserSchema.index({ username: 1 }, { unique: true });
certUserSchema.index({ role: 1, isActive: 1 });

const CertUser =
  mongoose.models.CertUser || mongoose.model("CertUser", certUserSchema);

module.exports = CertUser;
module.exports.CERT_ROLES = CERT_ROLES;
