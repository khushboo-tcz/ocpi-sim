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
    key: "certification_levels",
    value: {
      LEVEL_1: {
        label: "Level 1 · Pure OCPI 2.2.1 Mandatory",
        description:
          "All mandatory OCPI 2.2.1 standard fields (across all schemas), required Level 1 endpoints (no hidden HTTP 200 OCPI errors), authentication, headers, and core business flows.",
        minCompliancePct: 95,
        maxCritical: 0,
        maxHigh: 0,
        requireAllExecuted: true,
        requireLevel1Endpoints: true,
        requireAllMandatoryFields: true,
      },
      LEVEL_2: {
        label: "Level 2 · x-cih Custom Solutions",
        description:
          "When disabled (default), Level 2 equals Level 1 (aliased, does not block Level 3). Enable and configure custom x-cih headers, JSON fields, or LEVEL_2 test cases when ready.",
        enabled: false,
        aliasOfLevel1WhenDisabled: true,
        extensionTag: "x-cih",
        requiredHeaders: [],
        requiredFieldsByModule: {},
        minCompliancePct: 95,
        maxCritical: 0,
        maxHigh: 0,
        requireAllExecuted: true,
        customRulesNote:
          "Currently Level 2 == Level 1. Enable above and define expected x-cih headers, JSON field paths, or LEVEL_2 catalogue test cases when ready.",
      },
      LEVEL_3: {
        label: "Level 3 · Full Optional Field Integration",
        description:
          "Includes Level 1 & Level 2 plus optional OCPI 2.2.1 JSON schema fields across tested responses and extended features (Charging Profiles, Hub Client Info, Credit CDRs, signed_data, Reservations, Unlock Connector, and P2 edge cases).",
        minCompliancePct: 90,
        maxCritical: 0,
        maxHigh: 2,
        minOptionalFieldCoveragePct: 90,
        requireAllExecuted: true,
      },
    },
    description:
      "3-tier certification definitions: Level 1 (Mandatory OCPI 2.2.1 + Endpoints), Level 2 (Configurable x-cih custom solutions — currently aliased to Level 1), Level 3 (Mandatory + Optional field integration).",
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
