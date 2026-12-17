const mongoose = require("mongoose");

const ALL_PAGES = [
  "handshakes",
  "cpo",
  "cpo-locations",
  "emsp",
  "logs",
  "validator",
  "docs",
];

const userSchema = new mongoose.Schema(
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
    displayName: {
      type: String,
      trim: true,
      default: "",
      maxlength: 100,
    },
    passwordHash: {
      type: String,
      required: true,
    },
    role: {
      type: String,
      enum: ["USER"],
      default: "USER",
    },
    isActive: {
      type: Boolean,
      default: true,
      index: true,
    },
    allowedPages: {
      type: [String],
      enum: ALL_PAGES,
      default: ["handshakes", "cpo", "cpo-locations", "emsp", "logs"],
    },
    limits: {
      maxHandshakes: {
        type: Number,
        default: 2,
        min: 0,
      },
      maxCpoLocations: {
        type: Number,
        default: 5,
        min: 0,
      },
      maxActionsPerDay: {
        type: Number,
        default: 100,
        min: 0, // 0 = unlimited
      },
    },
    permissions: {
      canCreateHandshake: { type: Boolean, default: true },
      canDeleteHandshake: { type: Boolean, default: false },
      canCreateLocation: { type: Boolean, default: true },
      canDeleteLocation: { type: Boolean, default: false },
      canPushLocations: { type: Boolean, default: true },
      canPullEmspData: { type: Boolean, default: true },
      canRunCommands: { type: Boolean, default: true },
    },
    actionStats: {
      date: { type: String, default: "" }, // YYYY-MM-DD
      count: { type: Number, default: 0 },
    },
    lastLoginAt: {
      type: Date,
      default: null,
    },
  },
  {
    collection: "users",
    timestamps: true,
  }
);

userSchema.index({ username: 1 }, { unique: true });

module.exports = mongoose.model("User", userSchema);
module.exports.ALL_PAGES = ALL_PAGES;
