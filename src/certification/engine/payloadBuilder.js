/**
 * Dynamic OCPI 2.2.1 compliant fixture & negative payload builders.
 * All synthetic IDs use a project/run prefix so client test records are easy to identify & clean up.
 */

function isoNow(offsetMs = 0) {
  return new Date(Date.now() + offsetMs).toISOString();
}

function makePrefix(project) {
  const short = String(project?.assessmentId || "CERT")
    .replace(/[^A-Z0-9]/gi, "")
    .slice(-8)
    .toUpperCase();
  return `CRT${short}`;
}

function buildValidConnector(connId = "1", now = isoNow()) {
  return {
    id: connId,
    standard: "IEC_62196_T2",
    format: "SOCKET",
    power_type: "AC_3_PHASE",
    max_voltage: 400,
    max_amperage: 32,
    max_electric_power: 22000,
    tariff_ids: ["CRT-TAR-1"],
    last_updated: now,
  };
}

function buildValidEvse(evseUid = "CRT-EVSE-1", connId = "1", status = "AVAILABLE", now = isoNow()) {
  return {
    uid: evseUid,
    evse_id: `IN*CLT*E${evseUid}`,
    status,
    capabilities: ["REMOTE_START_STOP_CAPABLE", "RFID_READER"],
    connectors: [buildValidConnector(connId, now)],
    last_updated: now,
  };
}

function buildValidLocation({ countryCode = "IN", partyId = "CLT", id = "CRT-LOC-1", now = isoNow() } = {}) {
  return {
    country_code: countryCode,
    party_id: partyId,
    id,
    publish: true,
    name: "OCPI Certification Test Station",
    address: "100 Compliance Way",
    city: "Bengaluru",
    postal_code: "560001",
    country: "IND",
    coordinates: {
      latitude: "12.971599",
      longitude: "77.594566",
    },
    evses: [buildValidEvse(`${id}-EVSE1`, "1", "AVAILABLE", now)],
    time_zone: "Asia/Kolkata",
    last_updated: now,
  };
}

function buildValidSimpleTariff({ countryCode = "IN", partyId = "CLT", id = "CRT-TAR-1", now = isoNow() } = {}) {
  return {
    country_code: countryCode,
    party_id: partyId,
    id,
    currency: "INR",
    type: "REGULAR",
    elements: [
      {
        price_components: [
          { type: "ENERGY", price: 15.0, vat: 18, step_size: 1 },
          { type: "FLAT", price: 20.0, vat: 18, step_size: 1 },
        ],
      },
    ],
    last_updated: now,
  };
}

function buildValidComplexTariff({ countryCode = "IN", partyId = "CLT", id = "CRT-TAR-2", now = isoNow() } = {}) {
  return {
    country_code: countryCode,
    party_id: partyId,
    id,
    currency: "INR",
    type: "REGULAR",
    tariff_alt_text: [{ language: "en", text: "Peak & Off-Peak Certification Tariff" }],
    min_price: { excl_vat: 25, incl_vat: 29.5 },
    max_price: { excl_vat: 500, incl_vat: 590 },
    elements: [
      {
        price_components: [
          { type: "ENERGY", price: 18.0, vat: 18, step_size: 1 },
          { type: "PARKING_TIME", price: 60.0, vat: 18, step_size: 60 },
        ],
        restrictions: {
          start_time: "09:00",
          end_time: "21:00",
          day_of_week: ["MONDAY", "TUESDAY", "WEDNESDAY", "THURSDAY", "FRIDAY"],
        },
      },
      {
        price_components: [
          { type: "ENERGY", price: 12.0, vat: 18, step_size: 1 },
        ],
        restrictions: {
          start_time: "21:00",
          end_time: "09:00",
        },
      },
    ],
    energy_mix: {
      is_green_energy: true,
      energy_sources: [{ source: "SOLAR", percentage: 100 }],
    },
    last_updated: now,
  };
}

function buildValidToken({
  countryCode = "IN",
  partyId = "CLT",
  uid = "CRT-TOK-1",
  type = "RFID",
  valid = true,
  whitelist = "ALWAYS",
  now = isoNow(),
} = {}) {
  return {
    country_code: countryCode,
    party_id: partyId,
    uid,
    type,
    contract_id: `${countryCode}-${partyId}-CNT-${uid.slice(-4)}`,
    visual_number: `VIS-${uid}`,
    issuer: "ChargeRoam CertLab",
    valid,
    whitelist,
    language: "en",
    last_updated: now,
  };
}

function buildValidSession({
  countryCode = "IN",
  partyId = "CLT",
  id = "CRT-SES-1",
  locationId = "CRT-LOC-1",
  evseUid = "CRT-LOC-1-EVSE1",
  connectorId = "1",
  status = "ACTIVE",
  now = isoNow(),
} = {}) {
  return {
    country_code: countryCode,
    party_id: partyId,
    id,
    start_date_time: isoNow(-10 * 60 * 1000),
    kwh: 4.5,
    cdr_token: {
      country_code: countryCode,
      party_id: partyId,
      uid: "CRT-TOK-1",
      type: "RFID",
      contract_id: `${countryCode}-${partyId}-CNT-0001`,
    },
    auth_method: "AUTH_REQUEST",
    location_id: locationId,
    evse_uid: evseUid,
    connector_id: connectorId,
    currency: "INR",
    total_cost: { excl_vat: 67.5, incl_vat: 79.65 },
    charging_periods: [
      {
        start_date_time: isoNow(-10 * 60 * 1000),
        dimensions: [{ type: "ENERGY", volume: 4.5 }],
      },
    ],
    status,
    last_updated: now,
  };
}

function buildValidCdr({
  countryCode = "IN",
  partyId = "CLT",
  id = "CRT-CDR-1",
  sessionId = "CRT-SES-1",
  credit = false,
  creditReferenceId = undefined,
  includeSignedData = false,
  now = isoNow(),
} = {}) {
  const start = isoNow(-45 * 60 * 1000);
  const end = isoNow(-5 * 60 * 1000);
  const sign = credit ? -1 : 1;
  const cdr = {
    country_code: countryCode,
    party_id: partyId,
    id,
    start_date_time: start,
    end_date_time: end,
    session_id: sessionId,
    cdr_token: {
      country_code: countryCode,
      party_id: partyId,
      uid: "CRT-TOK-1",
      type: "RFID",
      contract_id: `${countryCode}-${partyId}-CNT-0001`,
    },
    auth_method: "AUTH_REQUEST",
    cdr_location: {
      id: "CRT-LOC-1",
      name: "OCPI Certification Test Station",
      address: "100 Compliance Way",
      city: "Bengaluru",
      postal_code: "560001",
      country: "IND",
      coordinates: { latitude: "12.971599", longitude: "77.594566" },
      evse_uid: "CRT-LOC-1-EVSE1",
      evse_id: `IN*${partyId}*E1`,
      connector_id: "1",
      connector_standard: "IEC_62196_T2",
      connector_format: "SOCKET",
      connector_power_type: "AC_3_PHASE",
    },
    currency: "INR",
    tariffs: [buildValidSimpleTariff({ countryCode, partyId, id: "CRT-TAR-1", now })],
    charging_periods: [
      {
        start_date_time: start,
        dimensions: [
          { type: "ENERGY", volume: 10.0 },
          { type: "TIME", volume: 0.667 },
        ],
      },
    ],
    total_cost: { excl_vat: sign * 150.0, incl_vat: sign * 177.0 },
    total_fixed_cost: { excl_vat: sign * 20.0, incl_vat: sign * 23.6 },
    total_energy: 10.0,
    total_energy_cost: { excl_vat: sign * 130.0, incl_vat: sign * 153.4 },
    total_time: 0.667,
    last_updated: now,
  };

  if (credit) {
    cdr.credit = true;
    if (creditReferenceId) cdr.credit_reference_id = creditReferenceId;
  }

  if (includeSignedData) {
    cdr.signed_data = {
      encoding_method: "OCMF",
      encoding_method_version: 1,
      public_key: "MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA",
      signed_values: [
        {
          nature: "Start",
          plain_data: "OCMF|{\"FV\":\"1.0\",\"GI\":\"CERT-METER\",\"RD\":[{\"RV\":10.0,\"RU\":\"kWh\"}]}",
          signed_data: "MEUCIQDCERTIFICATIONSIGNATURE0001",
        },
      ],
    };
  }

  return cdr;
}

function buildValidCredentials({ tokenB, versionsUrl, countryCode = "IN", partyId = "CRT" }) {
  return {
    token: tokenB,
    url: versionsUrl,
    roles: [
      {
        role: "EMSP",
        business_details: {
          name: "ChargeRoam CertLab",
          website: "https://example.com",
        },
        party_id: partyId,
        country_code: countryCode,
      },
    ],
  };
}

function buildClientInfo({ countryCode = "IN", partyId = "CRT", role = "CPO", status = "CONNECTED" } = {}) {
  return {
    party_id: partyId,
    country_code: countryCode,
    role,
    status,
    last_updated: isoNow(),
  };
}

module.exports = {
  isoNow,
  makePrefix,
  buildValidConnector,
  buildValidEvse,
  buildValidLocation,
  buildValidSimpleTariff,
  buildValidComplexTariff,
  buildValidToken,
  buildValidSession,
  buildValidCdr,
  buildValidCredentials,
  buildClientInfo,
};
