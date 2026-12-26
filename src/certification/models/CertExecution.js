const { mongoose } = require("../../db/connection");

const EXECUTION_STATUSES = [
  "PASS",
  "FAIL",
  "WARNING",
  "BLOCKED",
  "NOT_APPLICABLE",
  "NOT_EXECUTED",
];

const certExecutionSchema = new mongoose.Schema(
  {
    executionId: {
      type: String,
      required: true,
      unique: true,
      trim: true,
    },
    runId: {
      type: String,
      required: true,
      index: true,
    },
    runNumber: {
      type: Number,
      default: 1,
    },
    projectId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "CertProject",
      required: true,
      index: true,
    },
    assessmentId: {
      type: String,
      default: "",
    },
    testCaseId: {
      type: String,
      required: true,
      trim: true,
      uppercase: true,
      index: true,
    },
    testCaseSnapshot: {
      title: String,
      module: String,
      definitionVersion: String,
      ocpiVersion: String,
      category: String,
      priority: String,
      severity: String,
      executionType: String,
      interfaceType: String,
      specReference: String,
      expectedHttp: String,
      expectedOcpi: String,
      expectedResult: String,
      objective: String,
      itemType: String,
    },
    module: { type: String, required: true, index: true },
    role: { type: String, required: true },
    executionMode: {
      type: String,
      enum: ["AUTOMATED", "SEMI_AUTOMATED", "MANUAL"],
      default: "AUTOMATED",
    },
    request: {
      method: { type: String, default: "" },
      url: { type: String, default: "" },
      headers: { type: mongoose.Schema.Types.Mixed, default: {} },
      body: { type: mongoose.Schema.Types.Mixed, default: null },
    },
    response: {
      httpStatus: { type: Number, default: null },
      ocpiStatus: { type: Number, default: null },
      ocpiStatusMessage: { type: String, default: null },
      headers: { type: mongoose.Schema.Types.Mixed, default: {} },
      body: { type: mongoose.Schema.Types.Mixed, default: null },
    },
    expectedSummary: { type: String, default: "" },
    actualSummary: { type: String, default: "" },
    validationResults: [
      {
        rule: String,
        status: { type: String, enum: ["PASS", "FAIL", "WARN", "INFO"] },
        expected: mongoose.Schema.Types.Mixed,
        actual: mongoose.Schema.Types.Mixed,
        message: String,
        path: String,
        ignored: { type: Boolean, default: false },
        ignoredBy: { type: String, default: "" },
        ignoredAt: { type: Date, default: null },
        ignoredReason: { type: String, default: "" },
        _id: false,
      },
    ],
    status: {
      type: String,
      enum: EXECUTION_STATUSES,
      default: "NOT_EXECUTED",
      index: true,
    },
    severity: {
      type: String,
      enum: ["CRITICAL", "HIGH", "MEDIUM", "LOW", "INFO"],
      default: "HIGH",
      index: true,
    },
    isBreaking: {
      type: Boolean,
      default: false,
    },
    durationMs: {
      type: Number,
      default: null,
    },
    findings: {
      expected: { type: String, default: "" },
      actual: { type: String, default: "" },
      whyFailed: { type: String, default: "" },
      rootCause: { type: String, default: "" },
      violatedSpec: { type: String, default: "" },
      impact: { type: String, default: "" },
      recommendation: { type: String, default: "" },
      retestSteps: { type: String, default: "" },
      missingFields: { type: [String], default: [] },
      invalidFields: { type: [String], default: [] },
      breakingIssues: { type: [String], default: [] },
      advice: { type: [String], default: [] },
      fieldComparison: { type: mongoose.Schema.Types.Mixed, default: null },
    },
    issueLifecycle: {
      type: String,
      enum: ["OPEN", "ACKNOWLEDGED", "IN_REMEDIATION", "RESOLVED", "WONT_FIX"],
      default: "OPEN",
    },
    evidence: [
      {
        label: String,
        content: String,
        addedBy: String,
        addedAt: { type: Date, default: Date.now },
        _id: false,
      },
    ],
    remarks: { type: String, default: "", maxlength: 4000 },
    executedBy: { type: String, default: "SYSTEM" },
    executedByName: { type: String, default: "" },
    executedAt: { type: Date, default: Date.now, index: true },
  },
  {
    collection: "ocpi_certification_executions",
    timestamps: true,
  }
);

certExecutionSchema.index({ executionId: 1 }, { unique: true });
certExecutionSchema.index({ projectId: 1, testCaseId: 1, executedAt: -1 });
certExecutionSchema.index({ projectId: 1, runId: 1, module: 1 });
certExecutionSchema.index({ projectId: 1, status: 1, severity: 1 });

const CertExecution =
  mongoose.models.CertExecution ||
  mongoose.model("CertExecution", certExecutionSchema);

module.exports = CertExecution;
module.exports.EXECUTION_STATUSES = EXECUTION_STATUSES;
