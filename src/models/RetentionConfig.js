const mongoose = require("mongoose");

const retentionConfigSchema = new mongoose.Schema(
  {
    key: {
      type: String,
      unique: true,
      default: "DEFAULT",
    },
    mode: {
      type: String,
      enum: ["NO_EXPIRY", "LOGS_ONLY", "ALL_DATA"],
      default: "ALL_DATA",
    },
    retentionDays: {
      type: Number,
      default: 7, // 1 week default
      min: 0,
      max: 365,
    },
    includeHandshakes: {
      type: Boolean,
      default: false, // By default keep handshake profiles unless opted in
    },
    dailyRunHour: {
      type: Number,
      default: 2, // 02:00 server local time
      min: 0,
      max: 23,
    },
    lastRunAt: {
      type: Date,
      default: null,
    },
    lastRunTrigger: {
      type: String,
      enum: ["SCHEDULED", "MANUAL", null],
      default: null,
    },
    lastRunMode: {
      type: String,
      default: null,
    },
    lastRunSummary: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },
  },
  {
    collection: "retentionConfigs",
    timestamps: true,
  }
);

module.exports = mongoose.model("RetentionConfig", retentionConfigSchema);
