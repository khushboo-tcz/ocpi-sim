const { getConnectionStatus } = require("./connection");
const OcpiConnectionProfile = require("../models/OcpiConnectionProfile");
const { OcpiLocation } = require("../models/OcpiLocation");
const OcpiTariff = require("../models/OcpiTariff");
const OcpiSession = require("../models/OcpiSession");
const OcpiCdr = require("../models/OcpiCdr");
const OcpiToken = require("../models/OcpiToken");
const OcpiEndpoint = require("../models/OcpiEndpoint");
const OcpiEmspLocation = require("../models/OcpiEmspLocation");
const OcpiEmspTariff = require("../models/OcpiEmspTariff");
const OcpiEmspSession = require("../models/OcpiEmspSession");
const OcpiEmspCdr = require("../models/OcpiEmspCdr");
const OcpiApiLog = require("../models/OcpiApiLog");

async function dropLegacyIndexIfPresent(Model, indexNames) {
  try {
    const indexes = await Model.collection.indexes();
    const existingNames = new Set(indexes.map((i) => i.name));
    for (const name of indexNames) {
      if (existingNames.has(name)) {
        await Model.collection.dropIndex(name);
        console.log(`[Migration] Dropped legacy single-tenant index '${name}' on ${Model.collection.name}`);
      }
    }
  } catch (err) {
    // Ignore if collection does not exist yet
    if (err.codeName !== "NamespaceNotFound") {
      console.warn(`[Migration] Index cleanup warning on ${Model.collection.name}:`, err.message);
    }
  }
}

/**
 * Idempotent startup migration for multi-tenant support:
 * 1. Assigns legacy records missing `userId` to "SUPER_ADMIN" so existing data is preserved.
 * 2. Drops old single-tenant unique indexes that did not include `userId` so users don't collide.
 */
async function runMultiTenantMigration() {
  if (getConnectionStatus() !== "CONNECTED") return;

  try {
    const missingUserFilter = { $or: [{ userId: { $exists: false } }, { userId: null }] };
    const assignSuperAdmin = { $set: { userId: "SUPER_ADMIN" } };

    await Promise.all([
      OcpiConnectionProfile.updateMany(missingUserFilter, assignSuperAdmin),
      OcpiLocation.updateMany(missingUserFilter, assignSuperAdmin),
      OcpiTariff.updateMany(missingUserFilter, assignSuperAdmin),
      OcpiSession.updateMany(missingUserFilter, assignSuperAdmin),
      OcpiCdr.updateMany(missingUserFilter, assignSuperAdmin),
      OcpiToken.updateMany(missingUserFilter, assignSuperAdmin),
      OcpiEndpoint.updateMany(missingUserFilter, assignSuperAdmin),
      OcpiEmspLocation.updateMany(missingUserFilter, assignSuperAdmin),
      OcpiEmspTariff.updateMany(missingUserFilter, assignSuperAdmin),
      OcpiEmspSession.updateMany(missingUserFilter, assignSuperAdmin),
      OcpiEmspCdr.updateMany(missingUserFilter, assignSuperAdmin),
      OcpiApiLog.updateMany(missingUserFilter, assignSuperAdmin),
    ]);

    await Promise.all([
      dropLegacyIndexIfPresent(OcpiLocation, ["id_1", "country_code_1_party_id_1_id_1"]),
      dropLegacyIndexIfPresent(OcpiTariff, ["id_1", "country_code_1_party_id_1_id_1"]),
      dropLegacyIndexIfPresent(OcpiSession, ["country_code_1_party_id_1_id_1"]),
      dropLegacyIndexIfPresent(OcpiCdr, ["country_code_1_party_id_1_id_1"]),
      dropLegacyIndexIfPresent(OcpiToken, ["country_code_1_party_id_1_uid_1"]),
    ]);

    await Promise.all([
      OcpiLocation.createIndexes(),
      OcpiTariff.createIndexes(),
      OcpiSession.createIndexes(),
      OcpiCdr.createIndexes(),
      OcpiToken.createIndexes(),
    ]);
  } catch (err) {
    console.warn("[Migration] Multi-tenant migration warning:", err.message);
  }
}

module.exports = { runMultiTenantMigration };
