const { mongoose } = require("../../db/connection");

const certAuditLogSchema = new mongoose.Schema(
  {
    userId: { type: String, default: "SYSTEM", index: true },
    username: { type: String, default: "system" },
    displayName: { type: String, default: "" },
    role: { type: String, default: "SYSTEM" },
    projectId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "CertProject",
      default: null,
      index: true,
    },
    category: {
      type: String,
      enum: [
        "AUTH",
        "USER",
        "PROJECT",
        "CONNECTIVITY",
        "CATALOGUE",
        "EXECUTION",
        "ISSUE",
        "REPORT",
        "CONFIG",
      ],
      default: "PROJECT",
      index: true,
    },
    action: { type: String, required: true, index: true },
    summary: { type: String, required: true },
    targetType: { type: String, default: "" },
    targetId: { type: String, default: "" },
    metadata: { type: mongoose.Schema.Types.Mixed, default: {} },
    ipAddress: { type: String, default: "" },
    success: { type: Boolean, default: true },
  },
  {
    collection: "ocpi_certification_auditlogs",
    timestamps: { createdAt: true, updatedAt: false },
  }
);

certAuditLogSchema.index({ createdAt: -1 });
certAuditLogSchema.index({ projectId: 1, createdAt: -1 });
certAuditLogSchema.index({ userId: 1, action: 1, createdAt: -1 });

const CertAuditLog =
  mongoose.models.CertAuditLog ||
  mongoose.model("CertAuditLog", certAuditLogSchema);

module.exports = CertAuditLog;
