const CertConfig = require("../models/CertConfig");
const { getConnectionStatus } = require("../../db/connection");
const { DEFAULT_SCORING_CONFIG } = require("../utils/scoringUtil");

const DEFAULT_CONFIGS = [
  {
    key: "scoring_2_2_1",
    value: { ...DEFAULT_SCORING_CONFIG },
    description:
      "Scoring weights and certification decision thresholds for OCPI 2.2.1 assessments.",
  },
  {
    key: "supported_versions",
    value: [
      { version: "2.2.1", label: "OCPI 2.2.1 (Active)", enabled: true, default: true },
      { version: "2.1.1", label: "OCPI 2.1.1 (Planned)", enabled: false, default: false },
      { version: "2.3.0", label: "OCPI 2.3.0 (Planned)", enabled: false, default: false },
    ],
    description: "OCPI protocol versions available for certification assessments.",
  },
  {
    key: "platform_settings",
    value: {
      issuerName: "ChargeRoam CertLab",
      defaultTimeoutMs: 15000,
      defaultCallbackBaseUrl: "",
      maskTokensInReports: true,
      catalogueVersion: "1.0.0",
    },
    description: "Global issuer branding, HTTP timeouts, and report masking settings.",
  },
];

async function ensureDefaultConfigs() {
  if (getConnectionStatus() !== "CONNECTED") return;
  for (const cfg of DEFAULT_CONFIGS) {
    await CertConfig.updateOne(
      { key: cfg.key },
      { $setOnInsert: { ...cfg, updatedBy: "SYSTEM" } },
      { upsert: true }
    );
  }
}

async function getConfigValue(key, fallback = null) {
  if (getConnectionStatus() !== "CONNECTED") return fallback;
  const doc = await CertConfig.findOne({ key }).lean();
  return doc ? doc.value : fallback;
}

async function getAllConfigs() {
  if (getConnectionStatus() !== "CONNECTED") return DEFAULT_CONFIGS;
  await ensureDefaultConfigs();
  return CertConfig.find().sort({ key: 1 }).lean();
}

async function updateConfig(key, value, updatedBy = "SUPER_ADMIN", description = undefined) {
  const update = { value, updatedBy };
  if (description !== undefined) update.description = description;
  return CertConfig.findOneAndUpdate(
    { key },
    { $set: update },
    { upsert: true, new: true }
  ).lean();
}

module.exports = {
  DEFAULT_CONFIGS,
  ensureDefaultConfigs,
  getConfigValue,
  getAllConfigs,
  updateConfig,
};
