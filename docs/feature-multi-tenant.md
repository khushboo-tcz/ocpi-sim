# Change Summary — Branch `feature/multi-tenant`

**Branch:** `feature/multi-tenant` (branched from `0.0.1`)  
**Date:** December 7, 2026  
**Scope:** Multi-Tenant Data Isolation, Super Admin User Management, Per-User Page Access Control, Resource Quotas & Per-Handshake OCPI Token Isolation

---

## 1. Multi-User Authentication & Role Hierarchy

- **Added `src/models/User.js`**
  - Mongoose schema for onboarded simulator users (`username`, `displayName`, salted `scrypt` `passwordHash`, `role`, `isActive`, `allowedPages`, `limits: { maxHandshakes, maxCpoLocations }`, `lastLoginAt`).
- **Updated `src/services/authService.js` & `src/routes/authRoutes.js`**
  - Preserved hardcoded Super Admin credentials (`ocpi-sim-2027`) resolving to `role: "SUPER_ADMIN"` with full unrestricted access.
  - Added MongoDB user authentication (`authenticateUser`) with timing-safe `scrypt` password verification and `isActive` enforcement.
  - Updated `authMiddleware` to resolve the live user record from MongoDB on every request so deactivating a user or changing their page permissions/quotas takes effect immediately.
  - Added two-layer page & module access control:
    - Restricts browser routes (`/`, `/cpo`, `/cpo-locations`, `/emsp`, `/logs`, `/docs`, `/users`) with `403 Forbidden` (or redirects from `/` to the user's first allowed page).
    - Restricts `/api/*` modules (`/api/admin/users*`, `/api/emsp/*`, `/api/cpo/*`, `/api/simulation/*`, `/api/logs*`) with `403 Forbidden`.
  - Updated `POST /api/auth/login` and `public/login.html` to redirect users to their first allowed page (`redirectUrl`) after login.

---

## 2. Super Admin User Management (`/users`)

- **Added `src/routes/userAdminRoutes.js`** (mounted at `/api/admin/users`, Super Admin only)
  - `GET /api/admin/users` — Lists all onboarded users with live usage counts (`handshakes`, `cpoLocations`) vs. configured quotas.
  - `POST /api/admin/users` — Onboards a new user with username, display name, password, active status, allowed pages, and quotas.
  - `PUT /api/admin/users/:id` — Updates display name, optional password reset, active/suspended status, allowed pages, and quotas.
  - `DELETE /api/admin/users/:id` — Deletes a user and optionally wipes all their simulator data (`?deleteData=true`).
- **Added `public/users.html`** (served at `/users`)
  - Admin UI showing user stats, usage vs. quota badges, allowed page pills, quick Suspend/Activate toggle, Delete with optional data cleanup, and Create/Edit User modal.
- **Added `public/assets/nav-auth.js`** (included across `index.html`, `cpo.html`, `cpo-locations.html`, `emsp.html`, `logs.html`, `users.html`)
  - Displays the logged-in user badge and role (`SUPER ADMIN` / `USER`) in the sidebar footer.
  - Dynamically injects the **User Management** sidebar link for Super Admin only.
  - Hides restricted navigation links based on `user.allowedPages` and hides the Super Admin Factory Reset section for non-admin users.

---

## 3. Multi-Tenant Database Scoping, Migration & Quotas

- **Added `userId` (indexed, default `"SUPER_ADMIN"`) across all OCPI models:**
  - `src/models/OcpiConnectionProfile.js` (plus per-profile `simulatorCountryCode`, `simulatorPartyId`, `simulatorBusinessName` and `localToken` index)
  - `src/models/OcpiLocation.js` (composite unique index `{ userId, country_code, party_id, id }`)
  - `src/models/OcpiTariff.js` (composite unique index `{ userId, country_code, party_id, id }`)
  - `src/models/OcpiSession.js` (composite unique index `{ userId, country_code, party_id, id }`)
  - `src/models/OcpiCdr.js` (composite unique index `{ userId, country_code, party_id, id }`)
  - `src/models/OcpiToken.js` (composite unique index `{ userId, country_code, party_id, uid }`)
  - `src/models/OcpiApiLog.js` (indexed `{ userId, timestamp }`)
  - `src/models/OcpiEndpoint.js`, `OcpiEmspLocation.js`, `OcpiEmspTariff.js`, `OcpiEmspSession.js`, `OcpiEmspCdr.js`
- **Updated `src/services/cpoLocationService.js`** to strip `userId` from cleaned OCPI Location & Tariff payloads.
- **Added `src/db/migration.js`** (invoked on startup in `ocpi-simulator.js`)
  - Backfills legacy MongoDB documents missing `userId` to `"SUPER_ADMIN"`.
  - Drops legacy single-tenant unique indexes (`id_1`, `country_code_1_party_id_1_id_1`, `country_code_1_party_id_1_uid_1`) and ensures the new `userId`-scoped indexes are created.
- **Updated `src/routes/uiRoutes.js`**
  - Scoped `GET /api/connections`, `GET /api/status`, `POST /api/connections/select`, `DELETE /api/connections/:id`, `/api/emsp/*`, `/api/cpo/*` (locations, tariffs, sessions, CDRs, tokens), and `/api/logs` by `req.user.id` and profile ownership checks.
  - Enforced per-user `maxHandshakes` quota on `POST /api/handshake` and `POST /api/emsp/handshake`.
  - Enforced per-user `maxCpoLocations` quota on `POST /api/cpo/locations`.
  - Restricted `POST /api/admin/clear-all-data` to Super Admin only.

---

## 4. Per-Handshake OCPI Token & Inbound Routing Isolation

- **Updated `src/services/simulatorState.js`**
  - `persistHandshakeToDb` scopes lookups by `userId` and stores a unique per-handshake `localToken` (`SIM-<uuid>`) on each `OcpiConnectionProfile`.
  - `validateOcpiAuth` resolves incoming partner requests against `OcpiConnectionProfile.localToken` / `bootstrapToken`, attaching `req.connectionProfile`, `req.connectionProfileId`, and `req.tenantUserId`.
  - `trackedRequest` and `src/services/logger.js` record `userId` on outbound and inbound `OcpiApiLog` entries.
- **Updated `src/routes/commonOcpiRoutes.js`**
  - `validateVersionAuth` resolves per-profile tokens from MongoDB for `/ocpi/versions` and `/ocpi/2.2.1/details`.
- **Updated `src/routes/cpoRoutes.js` & `src/services/cpoPushService.js`**
  - CPO sender list endpoints (`GET /locations`, `/tariffs`, `/sessions`, `/cdrs`) filter by `req.tenantUserId`.
  - `pushLocationsToEmsp` scopes CPO profile and location queries by `userId`.

---

## 5. Multi-User Assignment, Fine-Grained Action Controls & Super Admin Visibility

- **Multi-User Sharing / Assignment (`assignedUserIds: [String]`):**
  - Added `assignedUserIds` to `OcpiConnectionProfile` and `OcpiLocation` so a single handshake or CPO location can be shared with **1, 3, or any number of users simultaneously** (e.g., an entire QA team).
  - `PUT /api/connections/:id/assign` and `PUT /api/cpo/locations/:id/assign` accept `{ assignedUserIds: [...] }` (while remaining backward-compatible with single-owner `{ userId }` transfer).
  - Upgraded **👥 Share / Assign Users** on `/` (card `⋮` menu) and **👥 Assign** on `/cpo-locations` (location row) to multi-select user checkbox modals, with `+N` shared-count badges on cards and rows.
- **Fine-Grained Action Permissions (`User.permissions`):**
  - `canCreateHandshake` / `canDeleteHandshake`
  - `canCreateLocation` / `canDeleteLocation`
  - `canPushLocations` (push CPO locations to partner eMSP)
  - `canPullEmspData` (pull locations/tariffs from partner CPO)
  - `canRunCommands` (send `START_SESSION` / `STOP_SESSION` commands)
- **Daily Action Rate Limit (`User.limits.maxActionsPerDay` & `User.actionStats`):**
  - Configurable daily action cap per user (`default: 100`, `0 = unlimited`). Every write/push/pull/command action increments the user's daily counter and returns `429 Too Many Requests` once the daily limit is reached.
- **Super Admin Whole-Picture Filtering & Utilization:**
  - **Handshake Connections (`/`):** Super Admin sees all handshakes across all users with owner/shared badges (`👤 @owner +N`) and a **Filter by User** dropdown.
  - **CPO Location Builder (`/cpo-locations`):** Super Admin sees all locations with owner/shared badges and a **Filter by User** dropdown.
  - **Traffic Logs (`/logs`):** Super Admin gets a **User (QA / Tenant)** filter dropdown to inspect all logs together or isolate a single user's traffic.
  - **User Management (`/users`):** Displays live utilization per user (`Handshakes`, `CPO Locations`, `Sessions`, `API Logs`, `Actions Today / Max`, `Self-create OK` vs. `Admin-assigned only`, and `Last Login`).

- **Background Data Retention & Daily Cleanup Scheduler (`src/models/RetentionConfig.js`, `src/services/retentionScheduler.js`):**
  - Persisted Super Admin retention policy with 3 modes: **`ALL_DATA`** (default: remove all operational data older than **7 days / 1 week**), **`LOGS_ONLY`** (remove traffic logs older than N days, or `0` to purge all logs), and **`NO_EXPIRY`** (disable auto-cleanup).
  - Runs automatically **daily** in the background (configurable run hour, default `02:00`), with optional `includeHandshakes` toggle.
  - Super Admin APIs (`GET /api/admin/retention`, `PUT /api/admin/retention`, `POST /api/admin/retention/run`) and UI panel on `/users` with **Save Policy**, **▶ Run Cleanup Now** (manual trigger), and **🗑 Remove All Logs Now** buttons plus Last Run / Next Daily Run status.

---

## 6. Files Changed

### New Files
- `src/models/User.js`
- `src/routes/userAdminRoutes.js`
- `src/db/migration.js`
- `public/users.html`
- `public/assets/nav-auth.js`
- `docs/feature-multi-tenant.md`

### Modified Files
- `ocpi-simulator.js`
- `src/services/authService.js`, `src/routes/authRoutes.js`
- `src/routes/uiRoutes.js`, `src/routes/commonOcpiRoutes.js`, `src/routes/cpoRoutes.js`
- `src/services/simulatorState.js`, `src/services/cpoLocationService.js`, `src/services/cpoPushService.js`, `src/services/logger.js`
- `src/models/OcpiConnectionProfile.js`, `OcpiLocation.js`, `OcpiTariff.js`, `OcpiSession.js`, `OcpiCdr.js`, `OcpiToken.js`, `OcpiApiLog.js`, `OcpiEndpoint.js`, `OcpiEmspLocation.js`, `OcpiEmspTariff.js`, `OcpiEmspSession.js`, `OcpiEmspCdr.js`
- `public/index.html`, `public/cpo.html`, `public/cpo-locations.html`, `public/emsp.html`, `public/logs.html`, `public/login.html`

---

## 7. Verification Notes
- Verified Node.js syntax across all new and modified backend JS files (`node -c`).
- Verified inline `<script>` syntax across all 7 HTML pages.
- Verified `scrypt` password hashing/verification and HMAC session token round-trip in Node.
- Pending live browser & MongoDB end-to-end verification after server restart (`npm start`).
