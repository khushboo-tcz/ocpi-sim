const mongoose = require("mongoose");

const accessRequestSchema = new mongoose.Schema(
  {
    fullName: {
      type: String,
      required: true,
      trim: true,
      maxlength: 120,
    },
    email: {
      type: String,
      required: true,
      trim: true,
      lowercase: true,
      maxlength: 180,
      index: true,
    },
    phone: {
      type: String,
      required: true,
      trim: true,
      maxlength: 30,
      index: true,
    },
    organization: {
      type: String,
      trim: true,
      default: "",
      maxlength: 140,
    },
    intendedRole: {
      type: String,
      enum: ["CPO", "EMSP", "BOTH", "QA_DEVELOPER", "OTHER"],
      default: "BOTH",
    },
    useCase: {
      type: String,
      trim: true,
      default: "",
      maxlength: 1500,
    },
    emailVerified: {
      type: Boolean,
      default: false,
    },
    phoneVerified: {
      type: Boolean,
      default: false,
    },
    status: {
      type: String,
      enum: ["PENDING", "APPROVED", "REJECTED"],
      default: "PENDING",
      index: true,
    },
    createdUsername: {
      type: String,
      trim: true,
      default: "",
    },
    adminNotes: {
      type: String,
      trim: true,
      default: "",
      maxlength: 1000,
    },
    reviewedBy: {
      type: String,
      default: null,
    },
    reviewedAt: {
      type: Date,
      default: null,
    },
    ipAddress: {
      type: String,
      default: "",
    },
  },
  {
    collection: "access_requests",
    timestamps: true,
  }
);

accessRequestSchema.index({ status: 1, createdAt: -1 });
accessRequestSchema.index({ createdAt: -1 });

module.exports = mongoose.model("AccessRequest", accessRequestSchema);
