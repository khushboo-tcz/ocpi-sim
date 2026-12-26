const { mongoose } = require("../../db/connection");

const CERT_DECISIONS = [
  "CERTIFIED",
  "CERTIFIED_WITH_OBSERVATIONS",
  "NOT_CERTIFIED",
  "ASSESSMENT_INCOMPLETE",
];

const REPORT_STATUSES = ["DRAFT", "PENDING_APPROVAL", "APPROVED", "REJECTED"];

const certReportSchema = new mongoose.Schema(
  {
    reportId: {
      type: String,
      required: true,
      unique: true,
      trim: true,
    },
    certificateNumber: {
      type: String,
      default: "",
      trim: true,
    },
    projectId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "CertProject",
      required: true,
      index: true,
    },
    assessmentId: { type: String, default: "" },
    runId: { type: String, default: "" },
    versionNumber: { type: Number, default: 1 },
    title: { type: String, default: "OCPI 2.2.1 Certification Report" },
    status: {
      type: String,
      enum: REPORT_STATUSES,
      default: "DRAFT",
      index: true,
    },
    decision: {
      type: String,
      enum: CERT_DECISIONS,
      default: "ASSESSMENT_INCOMPLETE",
      index: true,
    },
    decisionReasons: { type: [String], default: [] },
    targetLevel: {
      type: String,
      enum: ["LEVEL_1", "LEVEL_2", "LEVEL_3"],
      default: "LEVEL_1",
    },
    achievedLevel: {
      type: String,
      enum: ["NONE", "LEVEL_1", "LEVEL_2", "LEVEL_3"],
      default: "NONE",
    },
    levelBreakdown: { type: [mongoose.Schema.Types.Mixed], default: [] },
    issuerName: { type: String, default: "ChargeRoam CertLab" },
    executiveSummary: { type: mongoose.Schema.Types.Mixed, default: {} },
    scoringSnapshot: { type: mongoose.Schema.Types.Mixed, default: {} },
    moduleAnalysis: { type: [mongoose.Schema.Types.Mixed], default: [] },
    detailedResults: { type: [mongoose.Schema.Types.Mixed], default: [] },
    technicalFindings: {
      critical: { type: [mongoose.Schema.Types.Mixed], default: [] },
      high: { type: [mongoose.Schema.Types.Mixed], default: [] },
      medium: { type: [mongoose.Schema.Types.Mixed], default: [] },
      low: { type: [mongoose.Schema.Types.Mixed], default: [] },
      acceptedWarnings: { type: [mongoose.Schema.Types.Mixed], default: [] },
      advice: { type: [String], default: [] },
    },
    approvalHistory: [
      {
        action: String,
        status: String,
        decision: String,
        byUserId: String,
        byUsername: String,
        byRole: String,
        comment: String,
        timestamp: { type: Date, default: Date.now },
        _id: false,
      },
    ],
    generatedBy: { type: String, default: "" },
    generatedByName: { type: String, default: "" },
    approvedBy: { type: String, default: null },
    approvedByName: { type: String, default: null },
    approvedAt: { type: Date, default: null },
    remarks: { type: String, default: "", maxlength: 4000 },
  },
  {
    collection: "ocpi_certification_reports",
    timestamps: true,
  }
);

certReportSchema.index({ reportId: 1 }, { unique: true });
certReportSchema.index({ projectId: 1, versionNumber: -1 });
certReportSchema.index({ decision: 1, status: 1 });

const CertReport =
  mongoose.models.CertReport || mongoose.model("CertReport", certReportSchema);

module.exports = CertReport;
module.exports.CERT_DECISIONS = CERT_DECISIONS;
module.exports.REPORT_STATUSES = REPORT_STATUSES;
