const { mongoose } = require("../../db/connection");

const PROJECT_STATUSES = [
  "DRAFT",
  "CONNECTIVITY_CHECK",
  "IN_PROGRESS",
  "UNDER_REVIEW",
  "COMPLETED",
  "CERTIFIED",
  "CERTIFIED_WITH_OBSERVATIONS",
  "NOT_CERTIFIED",
  "ARCHIVED",
];

const certProjectSchema = new mongoose.Schema(
  {
    assessmentId: {
      type: String,
      required: true,
      unique: true,
      trim: true,
      uppercase: true,
    },
    clientInfo: {
      companyName: { type: String, required: true, trim: true, maxlength: 160 },
      clientIdentifier: { type: String, trim: true, default: "", maxlength: 80 },
      contactName: { type: String, trim: true, default: "", maxlength: 120 },
      contactEmail: { type: String, trim: true, lowercase: true, default: "", maxlength: 160 },
      contactPhone: { type: String, trim: true, default: "", maxlength: 40 },
      assessmentName: { type: String, required: true, trim: true, maxlength: 160 },
      description: { type: String, trim: true, default: "", maxlength: 2000 },
    },
    ocpiConfig: {
      role: {
        type: String,
        enum: ["CPO", "EMSP", "HUB"],
        required: true,
        default: "CPO",
        index: true,
      },
      version: {
        type: String,
        default: "2.2.1",
        trim: true,
      },
      countryCode: {
        type: String,
        required: true,
        uppercase: true,
        trim: true,
        maxlength: 3,
      },
      partyId: {
        type: String,
        required: true,
        uppercase: true,
        trim: true,
        maxlength: 5,
      },
      baseUrl: { type: String, required: true, trim: true },
      versionsUrl: { type: String, required: true, trim: true },
      credentialsUrl: { type: String, trim: true, default: "" },
      environment: {
        type: String,
        enum: ["UAT", "PRODUCTION"],
        default: "UAT",
      },
      authConfig: {
        authScheme: { type: String, enum: ["Token", "Bearer"], default: "Token" },
        tokenHeaderEncoding: { type: String, enum: ["BASE64", "RAW"], default: "BASE64" },
        tokenAEncrypted: { type: String, default: null },
        tokenAPreview: { type: String, default: null },
        tokenBEncrypted: { type: String, default: null },
        tokenBPreview: { type: String, default: null },
        tokenCEncrypted: { type: String, default: null },
        tokenCPreview: { type: String, default: null },
        customHeaderName: { type: String, default: "" },
        customHeaderValueEncrypted: { type: String, default: null },
      },
      callbackBaseUrl: { type: String, trim: true, default: "" },
      callbackRunToken: { type: String, default: "" },
      discoveredVersionDetailsUrl: { type: String, trim: true, default: "" },
      discoveredEndpoints: [
        {
          identifier: { type: String },
          role: { type: String },
          url: { type: String },
        },
      ],
      enabledModules: {
        type: [String],
        default: [
          "Transport & Security",
          "Versions",
          "Credentials",
          "Locations",
          "Tariffs",
          "Tokens",
          "Sessions",
          "CDRs",
          "Commands",
          "Charging Profiles",
          "Hub Client Info",
        ],
      },
      includeE2EFlows: { type: Boolean, default: true },
      allowDestructiveWrites: { type: Boolean, default: false },
    },
    catalogueVersion: {
      type: String,
      default: "1.0.0",
    },
    targetCertificationLevel: {
      type: String,
      enum: ["LEVEL_1", "LEVEL_2", "LEVEL_3"],
      default: "LEVEL_1",
      index: true,
    },
    assignedEngineerIds: {
      type: [String],
      default: [],
      index: true,
    },
    status: {
      type: String,
      enum: PROJECT_STATUSES,
      default: "DRAFT",
      index: true,
    },
    dates: {
      startDate: { type: Date, default: null },
      deadline: { type: Date, default: null },
      completedAt: { type: Date, default: null },
    },
    remarks: { type: String, default: "", maxlength: 4000 },
    lastConnectivityCheck: {
      checkedAt: { type: Date, default: null },
      overallStatus: { type: String, enum: ["PASS", "WARN", "FAIL", "NOT_RUN"], default: "NOT_RUN" },
      summary: { type: String, default: "" },
      checks: { type: [mongoose.Schema.Types.Mixed], default: [] },
    },
    lastEndpointMatrix: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },
    latestScore: {
      compliancePct: { type: Number, default: 0 },
      executionCoveragePct: { type: Number, default: 0 },
      totalApplicable: { type: Number, default: 0 },
      executed: { type: Number, default: 0 },
      pass: { type: Number, default: 0 },
      fail: { type: Number, default: 0 },
      warning: { type: Number, default: 0 },
      blocked: { type: Number, default: 0 },
      notApplicable: { type: Number, default: 0 },
      notExecuted: { type: Number, default: 0 },
      criticalIssues: { type: Number, default: 0 },
      recommendedDecision: { type: String, default: "ASSESSMENT_INCOMPLETE" },
      achievedLevel: {
        type: String,
        enum: ["NONE", "LEVEL_1", "LEVEL_2", "LEVEL_3"],
        default: "NONE",
      },
      updatedAt: { type: Date, default: null },
    },
    createdBy: { type: String, default: "SUPER_ADMIN" },
    updatedBy: { type: String, default: "SUPER_ADMIN" },
  },
  {
    collection: "ocpi_certification_projects",
    timestamps: true,
  }
);

certProjectSchema.index({ assessmentId: 1 }, { unique: true });
certProjectSchema.index({ "ocpiConfig.role": 1, status: 1 });
certProjectSchema.index({ assignedEngineerIds: 1, updatedAt: -1 });
certProjectSchema.index({ createdAt: -1 });

const CertProject =
  mongoose.models.CertProject || mongoose.model("CertProject", certProjectSchema);

module.exports = CertProject;
module.exports.PROJECT_STATUSES = PROJECT_STATUSES;
