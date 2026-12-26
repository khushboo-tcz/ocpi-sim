const { mongoose } = require("../../db/connection");

const certTestCaseSchema = new mongoose.Schema(
  {
    testCaseId: {
      type: String,
      required: true,
      trim: true,
      uppercase: true,
    },
    definitionVersion: {
      type: String,
      default: "1.0.0",
      trim: true,
    },
    ocpiVersion: {
      type: String,
      default: "2.2.1",
      trim: true,
      index: true,
    },
    itemType: {
      type: String,
      enum: ["MODULE", "E2E"],
      default: "MODULE",
    },
    module: {
      type: String,
      required: true,
      trim: true,
      index: true,
    },
    modulesCovered: {
      type: [String],
      default: [],
    },
    applicableRoles: {
      type: [String],
      default: ["ALL"],
      index: true,
    },
    interfaceType: {
      type: String,
      default: "Common",
      trim: true,
    },
    category: {
      type: String,
      default: "Happy Path",
      trim: true,
    },
    priority: {
      type: String,
      enum: ["P0", "P1", "P2", "P3"],
      default: "P1",
    },
    severity: {
      type: String,
      enum: ["CRITICAL", "HIGH", "MEDIUM", "LOW"],
      default: "HIGH",
    },
    isBreakingIfFailed: {
      type: Boolean,
      default: false,
    },
    certificationLevel: {
      type: String,
      enum: ["LEVEL_1", "LEVEL_2", "LEVEL_3"],
      default: "LEVEL_1",
      index: true,
    },
    extensionTag: {
      type: String,
      default: "",
      trim: true,
    },
    isOptionalFeature: {
      type: Boolean,
      default: false,
    },
    executionType: {
      type: String,
      enum: ["AUTOMATED", "SEMI_AUTOMATED", "MANUAL"],
      default: "AUTOMATED",
    },
    title: {
      type: String,
      required: true,
      trim: true,
    },
    objective: {
      type: String,
      default: "",
    },
    endpointSpec: {
      type: String,
      default: "",
    },
    httpMethod: {
      type: String,
      default: "GET",
    },
    pathPattern: {
      type: String,
      default: "",
    },
    preconditions: {
      type: [String],
      default: [],
    },
    testInput: {
      type: String,
      default: "",
    },
    requestTemplate: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },
    expectedHttp: {
      type: String,
      default: "200",
    },
    expectedOcpi: {
      type: String,
      default: "1000",
    },
    expectedResult: {
      type: String,
      default: "",
    },
    executionSteps: {
      type: [String],
      default: [],
    },
    validationRules: {
      type: [mongoose.Schema.Types.Mixed],
      default: [],
    },
    schemaRef: {
      type: String,
      default: null,
    },
    specReference: {
      type: String,
      default: "",
    },
    dependencies: {
      type: [String],
      default: [],
    },
    rcaTemplate: {
      possibleCauses: { type: [String], default: [] },
      impact: { type: String, default: "" },
      recommendation: { type: String, default: "" },
      retestSteps: { type: String, default: "" },
    },
    sourceFile: {
      type: String,
      default: "OCPI_2.2.1_Conformance_Test_Cases.xlsx",
    },
    sortOrder: {
      type: Number,
      default: 0,
    },
    isActive: {
      type: Boolean,
      default: true,
      index: true,
    },
    verificationStatus: {
      type: String,
      enum: ["PENDING", "CONFIRMED", "NEEDS_REVISION"],
      default: "PENDING",
      index: true,
    },
    verifiedBy: {
      type: String,
      default: "",
      trim: true,
    },
    verifiedAt: {
      type: Date,
      default: null,
    },
    verificationNotes: {
      type: String,
      default: "",
      maxlength: 1000,
    },
  },
  {
    collection: "ocpi_certification_testcases",
    timestamps: true,
  }
);

certTestCaseSchema.index(
  { ocpiVersion: 1, testCaseId: 1, definitionVersion: 1 },
  { unique: true }
);
certTestCaseSchema.index({ ocpiVersion: 1, module: 1, isActive: 1 });
certTestCaseSchema.index({ applicableRoles: 1, isActive: 1 });

const CertTestCase =
  mongoose.models.CertTestCase ||
  mongoose.model("CertTestCase", certTestCaseSchema);

module.exports = CertTestCase;
