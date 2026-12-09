const mongoose = require("mongoose");

const bugReportSchema = new mongoose.Schema(
  {
    bugKey: {
      type: String,
      required: true,
      unique: true,
      index: true,
      trim: true,
    },
    title: {
      type: String,
      required: true,
      trim: true,
      maxlength: 200,
    },
    category: {
      type: String,
      enum: [
        "HANDSHAKE",
        "CPO_DASHBOARD",
        "LOCATION_BUILDER",
        "EMSP_DASHBOARD",
        "SESSION_CDR",
        "TRAFFIC_LOGS",
        "AUTH_USERS",
        "API_OCPI",
        "UI_UX",
        "OTHER",
      ],
      default: "OTHER",
      index: true,
    },
    severity: {
      type: String,
      enum: ["LOW", "MEDIUM", "HIGH", "CRITICAL"],
      default: "MEDIUM",
      index: true,
    },
    status: {
      type: String,
      enum: ["OPEN", "IN_PROGRESS", "RESOLVED"],
      default: "OPEN",
      index: true,
    },
    endpoint: {
      type: String,
      trim: true,
      default: "",
      maxlength: 300,
    },
    description: {
      type: String,
      required: true,
      trim: true,
      maxlength: 4000,
    },
    expectedBehavior: {
      type: String,
      trim: true,
      default: "",
      maxlength: 2000,
    },
    actualBehavior: {
      type: String,
      trim: true,
      default: "",
      maxlength: 2000,
    },
    attachments: {
      type: [
        {
          name: { type: String, trim: true, maxlength: 180 },
          mimeType: { type: String, trim: true, maxlength: 60 },
          dataUrl: { type: String, required: true },
          sizeBytes: { type: Number, default: 0 },
        },
      ],
      default: [],
    },
    reportedByUserId: {
      type: String,
      required: true,
      index: true,
    },
    reportedByUsername: {
      type: String,
      required: true,
      trim: true,
    },
    reportedByName: {
      type: String,
      trim: true,
      default: "",
    },
    resolutionNotes: {
      type: String,
      trim: true,
      default: "",
      maxlength: 2000,
    },
    resolvedBy: {
      type: String,
      default: null,
    },
    resolvedAt: {
      type: Date,
      default: null,
    },
  },
  {
    timestamps: true,
    collection: "simulatorBugReports",
  }
);

bugReportSchema.index({ createdAt: -1 });

module.exports = mongoose.model("BugReport", bugReportSchema);
