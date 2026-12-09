# ChargeRoam — OCPI 2.2.1 Roaming Simulator Overview & Feature Guide

**ChargeRoam** (powered by ChargeZone) is an independent, multi-tenant **OCPI 2.2.1** EV Roaming Simulator designed for engineering, QA, and roaming partner onboarding teams. It operates seamlessly as a **CPO**, an **eMSP**, or in **Dual-Role (`BOTH`)** mode without requiring external sandbox dependencies.

---

## 1. Key Capabilities

### Handshake & Credentials Management (`/`)
- Supports **CPO**, **eMSP**, and **Dual-Role (`BOTH`)** OCPI 2.2.1 handshakes.
- Dual-role handshakes advertise both `CPO` and `EMSP` role objects and all 16 OCPI endpoints.
- Per-handshake **Simulator Country Code & Party ID** (editable inline).
- Compact handshake cards with **View Details** modal and separate **New Handshake** screen.
- Safe per-handshake deletion without impacting other active partner connections.

### Simulator as CPO (`/cpo` & `/cpo-locations`)
- **Location Builder (`/cpo-locations`)**: Create charging stations, EVSEs, connectors, and tariffs; one-click **My Current Location** geolocation; automatic `IN*<PARTY>*E<id>` EVSE ID generation; push locations directly to partner eMSPs.
- **CPO Dashboard (`/cpo`)**: Active CPO Connection switcher bar, Live Charging Session Simulation (`Preparing → Charging → Periodic PATCH updates → CDR POST`), tabbed views (`Live Session`, `Sessions`, `CDRs`, `Handshake Details`, `Discovered Endpoints`), eMSP attribution, and one-click **Close** for active sessions.

### Simulator as eMSP (`/emsp`)
- **Active eMSP Connection** switcher filtered strictly to eMSP / Dual-Role handshakes.
- Pull and browse CPO **Locations** (compact table with EVSE pop-up modal & remove-one/all) and **Tariffs**.
- Remote **`START_SESSION` / `STOP_SESSION`** commands with full OCPI 2.2.1 token fields (`country_code`, `party_id` from active handshake, `issuer: "ChargeRoam"`, `valid`, `whitelist`, `last_updated`).
- Receives inbound CPO `PUT/PATCH /sessions`, `POST /cdrs`, and `PATCH /locations` EVSE updates.
- **Interactive Live Charging Session** monitor (auto-refreshes every 3s with live PATCH history and one-click Stop).

### Observability & Data Lifecycle (`/logs` & `/docs`)
- **Paginated Traffic Logs (`/logs`)**: Server-side pagination (`25 / 50 / 100 / 200` rows/page) with combinable filters (**Handshake**, **Result**, **Direction**, **Method**, **Module**, **Sim Role**, **Date/Time Range**, **Search**, and **QA User**).
- **Automated Retention Scheduler**: Configurable daily background cleanup (`ALL_DATA`, `LOGS_ONLY`, or `NO_EXPIRY`; default 7 days) plus manual trigger. **Never deletes Handshakes, Locations, Users, or Bug Reports.**
- **Swagger UI (`/docs`)**: Interactive OpenAPI 3.0 documentation for all OCPI & simulator APIs.

### Multi-Tenant User Management (`/users` — Super Admin Only)
- Hardcoded **Super Admin** plus DB-backed onboarded QA/partner users (scrypt-hashed passwords).
- Per-user **Page Access** toggles, **Resource Quotas** (Max Handshakes, Max CPO Locations, Max Daily Actions), and **7 Action Permissions**.
- **Multi-user Sharing**: Assign a single Handshake or Location to multiple users simultaneously.

### Built-in Bug Reports & Issue Tracker (`/bugs`)
- Available to all authenticated users from the sidebar under **SUPPORT → Bug Reports**.
- Submit simulator bugs with Title, Area/Module, Severity, Related Endpoint, Steps to Reproduce, and Expected vs Actual behavior (`BUG-1001+`).
- **Protected Storage**: Stored in `simulatorBugReports` — completely unaffected by *Erase All Simulator Data*, *Clear Logs*, or the *Retention Scheduler*.
- **Super Admin Resolution**: Only Super Admin can update status (`OPEN → IN_PROGRESS → RESOLVED`) and add resolution notes; once marked **RESOLVED**, the issue is locked for audit history.
- **Password-Protected Deletion**: Only Super Admin sees the **Delete** button, and deletion requires server-side verification of the Super Admin password.

---

## 2. Presentation Deck
- Slide deck saved at: [ChargeRoam_Introduction.pptx](file:///Users/khushboomistry/Desktop/Codebase/ocpi-sim/docs/ChargeRoam_Introduction.pptx) (10 slides, 16:9 widescreen, ChargeZone branded).
