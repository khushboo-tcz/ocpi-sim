# ChargeRoam OCPI 2.2.1 Simulator — Multi-Tenant & User Management Plan

**Project:** ChargeRoam (OCPI 2.2.1 Roaming Simulator)  
**Document Type:** Problem Statement, Feature Requirements & Implementation Plan  
**Status:** Implemented on branch `feature/multi-tenant` (see `docs/feature-multi-tenant.md` for full change summary)  
**Date:** December 7, 2026

---

## 1. Problem Statement

Currently, **ChargeRoam** operates as a **single-user simulator**:
- Authentication relies on a single hardcoded credential with no concept of multiple users or roles.
- Core simulator state (`simulator` role/party ID, `activeProfileId`, inbound/outbound tokens, and live CPO charging simulation timers) is stored in **shared global memory**.
- All handshakes, locations, tariffs, sessions, CDRs, and traffic logs are shared across everyone who logs in.

As a result, when multiple users (QA engineers, integration partners, or customers) need to use the simulator simultaneously:
1. **Data collisions occur** — one user's handshake, locations, sessions, or traffic logs are visible to and overwritable by another user.
2. **Concurrent operations conflict** — two users running handshakes or live CPO sessions at the same time overwrite each other's tokens and active timers.
3. **No access control or usage limits exist** — there is no way to onboard users, restrict which dashboards/pages they can access, or cap how many handshakes or CPO locations a user can create.

---

## 2. Goals & Objectives

Transform ChargeRoam into a **multi-user, admin-governed OCPI 2.2.1 simulator** where:
- A **Super Admin** (using the existing hardcoded credentials) retains full control and manages all users.
- Multiple onboarded **Users** can work simultaneously in complete isolation (their own handshakes, locations, tariffs, sessions, CDRs, tokens, and traffic logs).
- The Super Admin controls **which pages each user can access** and **resource quotas** (e.g., max handshakes, max CPO locations) per user.

---

## 3. Feature Requirements

### 3.1 Authentication & Role Hierarchy

| Role | Authentication Source | Capabilities |
|---|---|---|
| **Super Admin** | Existing hardcoded credentials (`src/services/authService.js`) | Full access to all pages, User Management panel, global factory reset, and ability to view/manage all users' quotas & permissions. |
| **Onboarded User** | MongoDB `User` collection (created by Super Admin; no public self-signup) | Logs in with assigned username/email & hashed password. Sees **only** their own data, allowed pages, and operates within their configured quotas. |

**Login Resolution Flow:**
1. Check if submitted credentials match the **Super Admin** hardcoded credentials → grant `role: "SUPER_ADMIN"`.
2. Otherwise, query the **User Management** collection in MongoDB, verify the password hash (`bcrypt` / `crypto.scrypt`), and verify `isActive === true` → grant `role: "USER"` along with that user's `allowedPages` and `limits`.
3. Persist sessions (MongoDB-backed or signed JWT cookies) so server restarts do not log active users out.

---

### 3.2 User Management Module (Super Admin Only)

A dedicated **User Management** screen (visible only to Super Admin in the sidebar) supporting:
- **Onboard / Create User:** Username/Email, Display Name, Password, Active/Inactive status.
- **Edit User:** Reset password, toggle Active/Suspended status, modify page permissions, and adjust resource quotas.
- **Delete / Deactivate User:** Disable login immediately or remove user (with option to clean up their associated data).
- **Usage Overview:** Display each user's current usage vs. configured quota (`Handshakes: 1 / 2`, `CPO Locations: 4 / 5`, plus `Sessions` and `API Logs` utilization).
- **Creation Controls & Assignment:**
  - Toggle `canCreateHandshake` and `canCreateLocation` per user (self-service up to quota vs. Super Admin-assigned playground only).
  - Assign/reassign handshakes (`PUT /api/connections/:id/assign`) and CPO locations (`PUT /api/cpo/locations/:id/assign`) to specific users.
  - Super Admin **Filter by User** across Handshakes (`/`), CPO Location Builder (`/cpo-locations`), and Traffic Logs (`/logs`).

---

### 3.3 Per-User Page Access Control (Visibility & Route Guarding)

Super Admin configures which pages are enabled per user via checkboxes:
- Handshake Connections (`/`)
- CPO Dashboard (`/cpo`)
- CPO Location Builder (`/cpo-locations`)
- eMSP Dashboard (`/emsp`)
- Traffic Logs (`/logs`)
- Swagger / API Docs (`/docs`)

**Two-Layer Enforcement:**
1. **UI Layer:** Sidebar navigation dynamically hides pages not in `user.allowedPages`; after login, the user is redirected to their first allowed page.
2. **Backend Middleware:** Direct URL visits or `/api/*` calls to a restricted page/module return `403 Forbidden` (preventing bypass via direct URL navigation).

---

### 3.4 Per-User Resource Quotas & Limitations

Configurable per user by the Super Admin:
- **Max Handshakes** (e.g., default `2` — enforced on `POST /api/handshake` and inbound registration).
- **Max CPO Locations** (e.g., default `5` or `10` — enforced on `POST /api/cpo/locations`).
- *(Extensible)*: Max EVSEs per location, max concurrent simulated sessions.

**Enforcement:**
- Checked strictly on the **backend API** before creation, returning a clear `403` / `400` error (e.g., *"Handshake limit reached (2/2). Contact administrator to increase your quota."*).
- Displayed in the **UI** (e.g., `3 / 5 Locations Used` badge and disabled create button when quota is reached).

---

### 3.5 Strict User-Specific Data Isolation (Multi-Tenancy)

- **Database Scoping:** Add an indexed `userId` field to all user-owned collections:
  - `OcpiConnectionProfile`, `OcpiEndpoint`
  - `OcpiLocation`, `OcpiTariff`, `OcpiSession`, `OcpiCdr`, `OcpiToken`
  - `OcpiEmspLocation`, `OcpiEmspTariff`, `OcpiEmspSession`, `OcpiEmspCdr`
  - Traffic / Audit Logs
- **Composite Unique Indexes:** Include `userId` in unique indexes (e.g., `{ userId, country_code, party_id, id }`) so multiple users can independently create `LOC-1`, `TAR-1`, or connect to the same partner URL without collisions.
- **API Ownership Checks:** Every `/api/*` read, update, push, command, and delete verifies `record.userId === req.user.id`.
- **Factory Reset / Clear Data:**
  - Regular users can only clear **their own** data (if permitted).
  - Full database wipe remains **Super Admin only**.

---

### 3.6 Concurrent Multi-User OCPI Protocol Isolation

- **Remove Global Singletons:** Replace shared in-memory `simulator`, `state`, and `memory*` maps in `src/services/simulatorState.js` with per-profile MongoDB records.
- **Unique Per-Handshake Tokens:** Every handshake generates its own unique `localToken` (Token C) and `bootstrapToken` (Token A) stored on `OcpiConnectionProfile` (removing shared `CONFIG.localToken`).
- **Token-Based Inbound Routing:** Inbound partner calls to `/ocpi/...` resolve the exact `OcpiConnectionProfile` and `userId` strictly from the `Authorization` token (removing all fallbacks to global state).
- **Concurrent CPO Live Session Simulations:** Refactor `src/services/sessionSimulationService.js` from a single global active simulation to a per-profile/per-session map (`Map<profileId, simState>`) so multiple users can run live charging sessions and meter updates simultaneously without colliding.

---

## 4. Key Technical Risks & Mitigations

1. **Inbound Partner Routing (No Session Cookie):** External partners only send `Authorization: Token <token>`. Mitigated by generating unique per-handshake tokens and removing all global token fallbacks.
2. **Hidden Global State References:** Remaining references to `simulator.countryCode`, `state.activeProfileId`, or `CONFIG.localToken` could leak state across users. Mitigated by auditing and replacing all singleton reads with profile-scoped lookups.
3. **Concurrent Simulation Timers:** Shared timer variables would stop or overwrite another user's live charging session. Mitigated by keying active simulation state and intervals by `profileId` / `sessionId`.
4. **MongoDB Index & Legacy Data Migration:** Existing documents lack `userId` and existing unique indexes omit `userId`. Mitigated by a one-time migration assigning existing records to Super Admin and rebuilding unique indexes with `userId`.

---

## 5. Phased Implementation Plan & Effort Estimate

| Phase | Scope & Deliverables | Complexity | Estimated Effort |
|---|---|---|---|
| **Phase 1: Auth, User Management & Permissions** | `User` model, Super Admin vs. DB user login, persistent sessions, User Management UI (`/users`), page visibility middleware, quota checks (`maxHandshakes`, `maxCpoLocations`). | Medium | ~3–4 hrs (AI-assisted) / ~1.5 days manual |
| **Phase 2: Multi-Tenant DB & API Scoping** | Add `userId` + composite unique indexes across all models, legacy data migration script, scope all `/api/*` routes & traffic logs by `userId`, scope Clear Data. | Medium | ~2–3 hrs (AI-assisted) / ~1 day manual |
| **Phase 3: Concurrent OCPI & Simulation Isolation** | Unique per-handshake tokens, remove global `simulator`/`state` singletons, refactor `sessionSimulationService.js` to per-profile map, 2-user concurrent E2E testing. | High | ~3–4 hrs (AI-assisted) / ~1.5 days manual |

**Total Estimated Effort:** ~8–11 hours (AI-assisted across 3 phases) or ~4 developer days manually.
