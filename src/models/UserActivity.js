const mongoose = require("mongoose");

const ACTIVITY_CATEGORIES = [
  "AUTH",
  "HANDSHAKE",
  "LOCATION",
  "CPO",
  "EMSP",
  "SIMULATION",
  "BUGS",
  "ADMIN",
  "LOGS",
  "OTHER",
];

const userActivitySchema = new mongoose.Schema(
  {
    userId: {
      type: String,
      required: true,
      index: true,
    },
    username: {
      type: String,
      required: true,
      index: true,
    },
    displayName: {
      type: String,
      default: "",
    },
    role: {
      type: String,
      default: "USER",
    },
    category: {
      type: String,
      enum: ACTIVITY_CATEGORIES,
      default: "OTHER",
      index: true,
    },
    action: {
      type: String,
      required: true,
      index: true,
    },
    summary: {
      type: String,
      required: true,
    },
    method: {
      type: String,
      default: "",
    },
    path: {
      type: String,
      default: "",
    },
    statusCode: {
      type: Number,
      default: 200,
    },
    success: {
      type: Boolean,
      default: true,
      index: true,
    },
    targetId: {
      type: String,
      default: "",
    },
    targetName: {
      type: String,
      default: "",
    },
    details: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },
    ipAddress: {
      type: String,
      default: "",
    },
    userAgent: {
      type: String,
      default: "",
    },
  },
  {
    collection: "user_activities",
    timestamps: { createdAt: true, updatedAt: false },
  }
);

userActivitySchema.index({ createdAt: -1 });
userActivitySchema.index({ userId: 1, createdAt: -1 });
userActivitySchema.index({ category: 1, createdAt: -1 });
userActivitySchema.index({ action: 1, createdAt: -1 });

module.exports = mongoose.model("UserActivity", userActivitySchema);
module.exports.ACTIVITY_CATEGORIES = ACTIVITY_CATEGORIES;
