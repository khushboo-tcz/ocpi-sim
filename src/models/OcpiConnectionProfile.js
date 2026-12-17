const crypto = require("node:crypto");
const mongoose = require("mongoose");

const ocpiRoleSchema = new mongoose.Schema(
  {
    role: { type: String, enum: ["CPO", "EMSP", "HUB", "NAP", "NSP", "OTHER", "SCSP"], required: true },
    party_id: { type: String, required: true },
    country_code: { type: String, required: true },
    business_details: {
      name: { type: String },
      website: { type: String },
      logo: {
        url: { type: String },
        thumbnail: { type: String },
        category: { type: String },
        type: { type: String },
        width: { type: Number },
        height: { type: Number },
      },
    },
  },
  { _id: false }
);

const ocpiConnectionProfileSchema = new mongoose.Schema(
  {
    userId: { type: String, default: "SUPER_ADMIN", index: true },
    assignedUserIds: { type: [String], default: [], index: true },
    name: { type: String, default: "Default Partner" },
    ocpiVersion: { type: String, default: "2.2.1", trim: true },
    simulatorRole: { type: String, enum: ["CPO", "EMSP"], default: "EMSP", required: true },
    simulatorCountryCode: { type: String, default: "IN", uppercase: true, trim: true },
    simulatorPartyId: { type: String, default: "CZS", uppercase: true, trim: true },
    simulatorBusinessName: { type: String, default: "ChargeRoam" },
    connectionMode: {
      type: String,
      enum: ["HANDSHAKE", "DIRECT_BYPASS"],
      default: "HANDSHAKE",
      required: true,
    },
    remoteToken: { type: String, default: null }, // Stored credentials token (decrypted/redacted in views)
    localToken: { type: String, default: null },
    bootstrapToken: { type: String, default: null }, // Initial Token A for incoming registration before handshake
    remoteVersionsUrl: { type: String, default: null },
    remoteCredentialsUrl: { type: String, default: null },
    partnerLocationsUrl: { type: String, default: null },
    tokenHeaderFormat: { type: String, enum: ["RAW", "BASE64"], default: "BASE64" },
    partnerRoles: [ocpiRoleSchema],
    status: {
      type: String,
      enum: ["DISCONNECTED", "CONNECTING", "CONNECTED", "ERROR"],
      default: "DISCONNECTED",
      required: true,
    },
    lastError: { type: String, default: null },
    lastHandshakeAt: { type: Date, default: null },
  },
  {
    collection: "ocpiConnectionProfiles",
    timestamps: true,
  }
);

ocpiConnectionProfileSchema.index({ userId: 1, simulatorRole: 1, status: 1 });
ocpiConnectionProfileSchema.index({ simulatorRole: 1, status: 1 });
ocpiConnectionProfileSchema.index({ remoteVersionsUrl: 1 });
ocpiConnectionProfileSchema.index({ localToken: 1 });

module.exports = mongoose.model("OcpiConnectionProfile", ocpiConnectionProfileSchema);
