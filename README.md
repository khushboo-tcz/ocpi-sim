# ocpi-sim — ChargeRoam & ChargeRoam CertLab

A unified **OCPI 2.2.1** Node.js, Express 5, and MongoDB repository that hosts **two logically independent platforms** behind a single server and database — with completely separate authentication, UI, business logic, protocol callbacks, and MongoDB collections so **ChargeRoam CertLab** can be extracted into a standalone product in the future without major redevelopment.

---

## Purpose

| # | Platform | Purpose | Login URL | Home / Dashboard |
|---|---|---|---|---|
| **1** | **ChargeRoam** *(OCPI 2.2.1 Roaming Simulator)* | Interactive dual-role **CPO & eMSP simulator** for day-to-day integration testing, handshake setup, live charging session simulation, payload building, traffic logging, and debugging. | `/login` *(alias: `/simulator/login`)* | `/` *(alias: `/simulator/dashboard`)* |
| **2** | **ChargeRoam CertLab** *(OCPI 2.2.1 Compliance & Certification Platform)* | Evidence-based **client certification & compliance testing tool** backed by **161 OCPI 2.2.1 test cases** (153 module + 8 E2E flows), Ajv schema validation, side-by-side response debugging, RCA, and PDF/Excel/Markdown certification reports. | `/certification/login` | `/certification/dashboard` |

Both platforms are linked from the public front page at **`/welcome`** (unauthenticated visitors to `/` redirect to `/welcome`).

---

## Two Independent Logins & Auth Isolation

| Aspect | ChargeRoam (Simulator) | ChargeRoam CertLab (Certification) |
|---|---|---|
| **Login Page** | `/login` | `/certification/login` |
| **Auth APIs** | `/api/auth/login`, `/logout`, `/me` | `/api/certification/auth/login`, `/logout`, `/me` |
| **Session Cookie** | `ocpi_sim_session` | `ocpi_cert_session` *(isolated scope: `OCPI_CERTIFICATION`)* |
| **DB Users Collection** | `users` | `ocpi_certification_users` |
| **Roles** | `SUPER_ADMIN`, `USER` *(page & action quotas)* | `SUPER_ADMIN`, `CERT_ADMIN`, `CERT_ENGINEER`, `AUDITOR` |
| **Super Admin Access** | Existing Super Admin account (`src/services/authService.js`) | Same Super Admin password (and optional `CERT_ADMIN_USERNAME` override in `.env`) |
| **Access Requests** | Public form on `/welcome` → `access_requests` → reviewed in `/users` | Managed directly by Super Admin in `/certification/users` |

> Logging in or out of one platform does **not** affect the other. Passwords for DB users are hashed with `scrypt` and never exposed in UI responses or reports.

---

## 1. ChargeRoam — OCPI 2.2.1 Roaming Simulator

### Key Pages
- **Handshakes & Connections**: `/`
- **CPO Dashboard**: `/cpo`
- **CPO Location & Tariff Builder**: `/cpo-locations` *(alias: `/location-builder`)*
- **eMSP Explorer**: `/emsp`
- **Traffic & Audit Logs**: `/logs`
- **JSON Schema Validator**: `/validator`
- **Bug Reports**: `/bugs`
- **Swagger / OpenAPI Docs**: `/docs` (`/swagger.json`)
- **Super Admin Only**:
  - User Management & Access Requests: `/users`
  - User Assignments: `/assignments`
  - User Activity: `/activity`
  - Background Data Retention & Cleanup Scheduler: `/retention`

### Protocol Routes
- Common (Discovery & Credentials): `/ocpi/versions`, `/ocpi/2.2.1/...`
- CPO 2.2.1 Endpoints: `/ocpi/cpo/2.2.1/...`
- eMSP 2.2.1 Endpoints: `/ocpi/emsp/2.2.1/...`

---

## 2. ChargeRoam CertLab — OCPI 2.2.1 Compliance & Certification Platform

### Key Pages
- **Dashboard**: `/certification/dashboard`
- **Certification Projects & Onboarding**: `/certification/projects`
- **Project Workspace** *(8 tabs: Overview, Client Config, Connectivity, Test Cases, Execution Results, Issues & RCA, Reports, Audit History)*: `/certification/projects/:id`
- **Test Case Catalogue** *(161 cases from `docs/OCPI_2.2.1_Conformance_Test_Cases.xlsx`)*: `/certification/catalogue`
- **Test Execution Console**: `/certification/execute`
- **Immutable Execution History**: `/certification/history`
- **Issue Management & RCA**: `/certification/issues`
- **Certification Reports & Approvals**: `/certification/reports`
- **User Management** *(Super Admin)*: `/certification/users`
- **Configuration** *(scoring formula, thresholds, issuer name, OCPI versions)*: `/certification/config`
- **Audit Logs**: `/certification/audit-logs`

### Core Capabilities
- **Dynamic OCPI URL Discovery**: Reads exact `url` values from `GET /versions` and `version_details.endpoints[]` rather than hardcoding module paths. Warns on deprecated OCPI `"2.2"` (allowed with `WARN`) and on version/URL mismatches.
- **10-Point Connectivity Preflight**: Reachability, OCPI envelope, schema validation, version match, missing/invalid token rejection, HTTP method check, endpoint discovery, role interface check, and credentials readiness.
- **Schema & Business-Rule Validation**: Uses Ajv with `src/schemas/ocpi/` (194 OCPI schemas across `2.1.1`, `2.2`, `2.2.1`, and `2.3`) plus built-in inline OCPI 2.2.1 response schemas (`empty`, `tokens.authorize`, `charging_preferences`, `hubclientinfos`) and deep Tariff/Location rules.
- **Side-by-Side Debug Inspector**: Inspect any test case with **Expected Schema** vs **Actual Response JSON Body** (plus masked request & response headers), each with one-click copy buttons.
- **Separate Mock Counterparty Callbacks**: Run-scoped endpoints at `/ocpi-cert/:projectId/:runToken/...` (completely isolated from `/ocpi/*`).
- **Report Exports & Approval Workflow**: Generate versioned reports (`DRAFT` → `PENDING_APPROVAL` → `APPROVED` / `REJECTED`) downloadable as **PDF (`.pdf`)**, **Excel (`.xlsx`)**, and **Markdown (`.md`)**.
- **Security**: Client OCPI tokens are encrypted at rest with **AES-256-GCM** and masked in logs, UI responses, and exported reports.

---

## MongoDB Architecture (One Database, Isolated Collections)

Both platforms share the single MongoDB connection (`src/db/connection.js`, default database: `ocpi_simulator`), using strictly separated collections:

- **Simulator collections** *(unchanged)*: `users`, `user_activities`, `access_requests`, `retentionConfigs`, `simulatorBugReports`, `ocpiConnectionProfiles`, `ocpiVersions`, `ocpiEndpoints`, `ocpiApiLogs`, `ocpiLocations`, `ocpiTariffs`, `ocpiSessions`, `ocpiCdrs`, `ocpiTokens`, `ocpiEmspLocations`, `ocpiEmspTariffs`, `ocpiEmspSessions`, `ocpiEmspCdrs`.
- **CertLab collections** *(prefix: `ocpi_certification_`)*:
  - `ocpi_certification_users`
  - `ocpi_certification_projects`
  - `ocpi_certification_testcases`
  - `ocpi_certification_executions` *(immutable — reruns never overwrite prior records)*
  - `ocpi_certification_reports`
  - `ocpi_certification_auditlogs`
  - `ocpi_certification_configurations`

> The Simulator's **Data Retention Scheduler** (`/retention`) never deletes `ocpi_certification_*` collections, bug reports, users, or access requests.

---

## Getting Started

### Prerequisites
- **Node.js** `>= 18.20.x`
- **MongoDB** (local or Atlas)

### Install & Run
```bash
npm install
cp .env.example .env
# Edit .env with your MONGODB_URI and secrets
npm start
```

On startup, the server connects to MongoDB, runs simulator migrations, seeds default CertLab configurations, and seeds all **161 OCPI 2.2.1 test cases** into `ocpi_certification_testcases`.

### Re-importing the Test Case Excel Suite
To regenerate `src/certification/suites/ocpi-2.2.1.json` after updating `docs/OCPI_2.2.1_Conformance_Test_Cases.xlsx`:
```bash
node scripts/import-cert-testcases.js
```

---

## Key Environment Variables

See `.env.example` for the full list.

| Variable | Platform | Notes |
|---|---|---|
| `PORT` | Shared | Server port (default: `3000`) |
| `MONGODB_URI` | Shared | MongoDB connection string |
| `OCPI_BASE_URL` | Simulator | Base URL advertised by Simulator endpoints |
| `OCPI_INBOUND_BOOTSTRAP_TOKEN` | Simulator | Bootstrap token for inbound registration |
| `OCPI_LOCAL_TOKEN` | Simulator | Local persistent credentials token (optional) |
| `ENABLE_ACCESS_REQUEST_OTP` | Simulator | Toggle OTP verification on `/welcome` (`true`/`false`) |
| `CERT_SESSION_SECRET` | CertLab | Signing secret for `ocpi_cert_session` *(set in production)* |
| `CERT_ENCRYPTION_KEY` | CertLab | 64-char hex key for AES-256-GCM token encryption *(required in production)* |
| `CERT_ADMIN_USERNAME` | CertLab | Optional separate Super Admin username for `/certification/login` |
| `CERT_PUBLIC_BASE_URL` | CertLab | Public HTTPS URL for mock counterparty / async command callbacks |

Generate a 64-char hex encryption key:
```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

> **Note**: Both platforms support synced **Light & Dark themes** via the top-right toggle button (persisted in `localStorage` under `chargeroam_theme`).

---

## Project Structure

```text
ocpi-sim/
├── ocpi-simulator.js                 # Main Express 5 entry point (mounts both modules)
├── docs/
│   └── OCPI_2.2.1_Conformance_Test_Cases.xlsx
├── scripts/
│   └── import-cert-testcases.js      # Excel -> JSON test suite importer
├── src/
│   ├── db/                           # Shared MongoDB connection & migrations
│   ├── models/                       # Simulator Mongoose models
│   ├── routes/                       # Simulator & OCPI protocol routes
│   ├── services/                     # Simulator auth, push/pull, logging, retention
│   ├── schemas/ocpi/                 # 194 OCPI JSON schemas (2.1.1 / 2.2 / 2.2.1 / 2.3)
│   └── certification/                # Independent ChargeRoam CertLab backend module
│       ├── index.js                  # Mount & startup seed entry
│       ├── middleware/               # CertLab auth & RBAC middleware
│       ├── models/                   # ocpi_certification_* Mongoose models
│       ├── engine/                   # HTTP client, Ajv schema & rule validators, callbacks
│       ├── routes/                   # /api/certification/* & /ocpi-cert/*
│       ├── services/                 # Auth, users, projects, connectivity, runner, reports
│       ├── suites/                   # ocpi-2.2.1.json (161 cases)
│       └── utils/                    # AES-256-GCM crypto, masking, scoring
└── public/
    ├── welcome.html                  # Public front page (links to both logins)
    ├── login.html                    # Simulator login
    ├── *.html & assets/              # Simulator dashboards & shared theme/auth JS
    └── certification/                # Independent ChargeRoam CertLab UI (12 pages)
```
