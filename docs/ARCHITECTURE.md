# E-Set Digital Management System
## Architecture

## 1. System Purpose

The E-Set Digital Management System is a modular internal operational management platform.

It is not a single-purpose Gate Pass application.

Gate Pass is the first operational module.

Future modules may include:

- Inventory
- Procurement
- Material Receiving
- Material Issue / Usage / Return
- Fleet
- Maintenance
- WTG Operations
- E-BOP Operations
- Civil
- HSE
- Workforce / Attendance
- Notifications
- Reporting
- Management Dashboard
- Documents
- other future internal workflows

Modules must be introduced incrementally.

Gate Pass must reach a stable MVP before Inventory development begins.

---

## 2. High-Level Architecture

The intended architecture is:

```text
React PWA
    |
    | HTTPS REST API
    v
Node.js + Express
    |
    v
PostgreSQL
```

The frontend must never connect directly to PostgreSQL.

The Express backend is the trusted application layer.

---

## 3. Frontend

Technology:

- React
- Vite
- Progressive Web App (PWA)

Conceptual structure:

```text
frontend/
└── src/
    ├── app/
    ├── core/
    ├── shared/
    └── modules/
        └── gate-pass/
```

The frontend is responsible for:

- user interface,
- forms,
- local UI state,
- authorized data presentation,
- calling backend APIs,
- responsive/mobile experience,
- future PWA/offline behavior.

The frontend is an untrusted client for security purposes.

Frontend controls may improve user experience but must never be treated as authoritative security enforcement.

API communication must be centralized rather than duplicated throughout React components.

---

## 4. Backend

Technology:

- Node.js
- Express
- REST API

Versioned API base:

```text
/api/v1
```

The backend is responsible for:

- authentication,
- authorization,
- business logic,
- backend validation,
- database access,
- secure state transitions,
- server-generated timestamps,
- secure identifier/token generation,
- audit logging,
- file access authorization,
- sensitive configuration.

Preferred request flow:

```text
Route
  ↓
Middleware
  ↓
Controller
  ↓
Service
  ↓
Repository / Database Layer
  ↓
PostgreSQL
  ↓
Response
```

Large amounts of business logic must not be placed directly inside route definitions.

---

## 5. Database

Database:

**PostgreSQL**

PostgreSQL is required because the system needs:

- relational data,
- foreign keys,
- constraints,
- transactions,
- auditability,
- modular business records,
- strong data integrity,
- secure authorization patterns.

All schema changes must use migrations.

Manual undocumented production schema changes are prohibited.

The application should use a reputable database library, ORM or query builder that supports migrations.

The exact library will be selected before database implementation.

---

## 6. Shared Platform Layer

Shared functionality should not be independently reimplemented by every business module.

Potential shared systems include:

- authentication,
- authorization,
- users,
- departments,
- roles,
- permissions,
- notifications,
- audit logging,
- file/storage handling,
- centralized error handling,
- backend logging,
- API client,
- database configuration,
- validation helpers,
- reporting/export,
- email,
- security middleware,
- health checks.

Shared functionality must expose clear interfaces.

---

## 7. Business Modules

Business-specific logic belongs inside its module.

Examples:

```text
backend/src/modules/gate-pass/
frontend/src/modules/gate-pass/
```

Future modules may include:

```text
modules/inventory/
modules/procurement/
modules/maintenance/
```

Procurement estimated pricing is implemented as its own bounded module
(`backend/src/modules/procurement/` and
`frontend/src/modules/procurement/`). Material Demand continues to own the
operational request, first approvals, lifecycle status, and audit stream;
Procurement owns the separately protected commercial header/lines and
orchestrates the atomic pricing-submission transition through the Demand
repository interface. Ordinary Demand detail queries never join the
commercial tables.

Checkpoints 6-8 extend the same modular-monolith pattern with four more
bounded modules — `ipo/` (the approved purchasing document, its numbering
and purchasing progress), `delivery-challan/` (operational delivery),
`receiving/` (physical receipt, temporary Site Administrator custody, handover,
confirmation) and `reports/procurement-reports.*` (permission-aware Excel
export) — plus shared, single-implementation infrastructure in
`shared/documents/` (configurable numbering, PDF layout primitives, stored
document delivery), `shared/authorization/supply-chain-scope.js` (one
three-tier scope resolver reused by all three chain modules) and
`shared/audit/procurement-audit.repository.js`.

Two cross-cutting rules keep those modules safe together:

- **One documented lock order for the whole chain: Demand → Pricing → IPO →
  Delivery Challan → Material Receipt.** Every writer takes the subset of
  locks it needs in that order, and re-validates state only AFTER acquiring
  them; an unlocked read is used solely to discover which parent rows to
  lock. This is what lets Procurement close purchasing while a Team Lead
  confirms the last receipt without deadlocking.
- **Commercial data is a projection decision, never a filtering one.** A
  request without price authority never SELECTs a price column — in the API,
  in the documents, or in the exports.

Delivery Challan and Gate Pass remain entirely separate domains, sharing no
foreign key in either direction.

Checkpoint 5 keeps that boundary while coordinating the final gate through
defined repository/service interfaces. Material Demand owns staged immutable
approval decisions and lifecycle outcomes; Procurement owns server-sequenced
Pricing versions and protected commercial reads. Both flows acquire locks in
the consistent order Demand → current Pricing. FINAL decisions reference the
exact Pricing header through a composite database constraint. Rejection may
create a later Procurement DRAFT only through the explicit repricing action;
submitted versions are never reopened. `READY_FOR_IPO` is now an audited
boundary crossed inside the final-approval transaction itself: completing
the gate generates the official IPO entity in that same transaction and
moves the Demand on to `IPO_GENERATED`.

A module must not directly manipulate another module's internal controller logic, React state or private database implementation.

Cross-module interaction should occur through defined services/interfaces.

---

## 8. Module Isolation

**Module registry (V2).** Every module is declared by a trusted manifest and
gated server-side by its lifecycle state (enabled / read-only / maintenance /
disabled; planned modules are not implemented), company-wide or per site. See
`docs/v2/MODULE_REGISTRY.md` and AGENTS.md §12. Adding a module must not
require changes to the application shell, the authorization engine, the
navigation framework or the administration center beyond registering its
manifest, gating its routes and listing its navigation items.


Module independence is a major architectural requirement.

After Gate Pass becomes stable, adding Inventory must not randomly break Gate Pass.

Protection mechanisms include:

- clear module boundaries,
- regression tests,
- shared interfaces,
- database migrations,
- clean Git checkpoints,
- focused changes,
- review of shared-code dependencies.

Before modifying shared functionality, determine which existing modules depend on it.

---

## 9. API Design

All application APIs should live under:

```text
/api/v1
```

Examples:

```text
/api/v1/health
/api/v1/auth
/api/v1/gate-passes
```

API communication from React must use a central API service.

Frontend environment configuration may contain public configuration such as:

```text
VITE_API_URL=
VITE_BUILD_REVISION=
```

It must not contain backend secrets.

Liveness (`GET /api/v1/health`) reports only that the process can answer.
Readiness (`GET /api/v1/health/ready`) verifies the migration ledger, physical
load-bearing schema, and the database serving boundary required by that backend
revision. In production the check runs through the API's `esdms_runtime`
connection and requires current least-privilege provisioning: safe role
attributes, schema usage without create, reviewed table/function access, no
sequence or migration-ledger access, no ownership, and the expected RLS
policies. It reports only non-secret revision/version identifiers and
compatibility booleans; it never repairs drift. `/diagnostics` compares the
stamped frontend revision with the backend and database compatibility state
without adding noise to normal UI.

---

## 10. Data Flow and Trust Boundary

The browser is untrusted.

Authoritative flow:

```text
User
  ↓
React
  ↓
HTTPS
  ↓
Express authentication / authorization / validation
  ↓
Business logic
  ↓
PostgreSQL
```

React must not be allowed to authoritatively determine:

- user identity,
- roles,
- departments,
- permissions,
- ownership,
- approval authority,
- sensitive status transitions,
- server timestamps,
- access scope.

The backend validates those decisions.

---

## 11. PWA and Offline Architecture

The frontend is an installable PWA generated by `vite-plugin-pwa`.

The current service worker precaches only the versioned application shell.
Every `/api/` request uses `NetworkOnly`, `/api/` is excluded from the SPA
navigation fallback, and private Workforce files/data are never precached or
used as an offline fallback. Authentication remains in the HttpOnly cookie;
the frontend stores no access token or private Workforce record in Web
Storage. Only a non-sensitive notification last-view timestamp uses
`localStorage`.

Offline functionality must not be implemented by indiscriminately caching authenticated APIs.

Any future offline data capability must explicitly address:

- which data can be stored locally,
- action queues,
- idempotency,
- conflicts,
- authentication expiration,
- sync status,
- server reconciliation,
- evidence uploads,
- safe cleanup of local files.

The server remains authoritative after synchronization.

---

## 12. Development Sequence

Initial development sequence:

### Foundation

1. verify development tools,
2. initialize repository,
3. establish repository documentation,
4. scaffold React/Vite frontend,
5. scaffold Express backend,
6. implement `/api/v1/health`,
7. verify frontend-to-backend communication,
8. create first clean Git checkpoint.

### Platform

9. PostgreSQL connection,
10. migrations,
11. users,
12. authentication,
13. protected endpoint,
14. roles,
15. departments,
16. permissions,
17. authorization.

### First Business Module

18. Gate Pass.

Inventory must not begin before Gate Pass MVP stabilization and review.

---

## 13. Current Status

Current stage:

**Gate Pass MVP built and security-hardened; not yet deployed**

The Gate Pass module (schema, backend workflow/PDF/QR/outbox, frontend UI,
guard workflow, PWA) is implemented end-to-end, followed by four
independent security/architecture reviews and fix passes addressing their
findings — see `docs/DECISIONS.md` for what changed and why, and
`docs/MODULES.md` for per-module status. Deployment readiness work across
those passes covers: configurable `HOST` binding; a config-selected
storage provider (`local` for dev/single-instance, `supabase` for
production) with a request timeout covering full response-body
consumption, not just headers; fail-fast production config validation
(`src/config/env.js`), including public-suffix-aware (`tldts`) same-site
cookie topology validation between `FRONTEND_ORIGIN` and `API_PUBLIC_URL`,
both required to be bare origins (no path/query/fragment/credentials);
row-locked cancellation/finalization concurrency handling, including
compensating storage cleanup if the DB transaction fails at any point
after upload, even at `COMMIT` itself; and a stale-lease outbox worker
that distinguishes internal (safely reclaimed) from external delivery
(never blindly resent) jobs.

No production deployment exists yet; deployment is explicitly gated on
independent re-review of the fix passes. Even once code review concludes,
three integration points remain externally unverified until an actual
deployment exercises them: the Render same-site domain topology, a real
Supabase Storage project/bucket, and a real Meta WhatsApp integration
(currently a simulated provider only) — see `docs/SECURITY.md` §5.2, §9,
§11 and `README.md`.

Procurement & Material Receiving V1 is implemented end to end (Checkpoints
1-8: Material Catalog → Demand → approvals → Procurement pricing → final
approval → IPO → purchasing → Delivery Challan → Receiving, plus documents and
exports) — see `docs/PROCUREMENT_RECEIVING_SPEC.md` and `docs/DECISIONS.md`.
Workforce / Employee Management, Fleet master data and System Administration
(CMS, branding, cloud storage) are also implemented; see `docs/MODULES.md` §15.
Full Inventory (stock ledger/balances), Attendance, Maintenance and HSE remain
unstarted.

The V2 upgrade (module registry, IT Administration Center, Attendance,
rotation/leave engine, Reports Center, backup/recovery) is planned and tracked
in `docs/v2/` — start at `docs/v2/CURRENT_STATUS.md`.

## V2 current implementation boundaries

The earlier implementation-status sections describe the pre-V2 checkpoint.
Attendance, versioned entitlements, component lifecycle, protected IT authority,
Reports & Exports and encrypted Backup & Recovery are now implemented locally.
Current registry/provider counts and lifecycle evidence are in
[v2/COMPONENT_AUDIT.md](v2/COMPONENT_AUDIT.md); extension steps are in
[v2/COMPONENT_DEVELOPMENT.md](v2/COMPONENT_DEVELOPMENT.md).

Phase 9 retains the modular monolith. Presentation settings use typed existing
CMS storage; P-24 belongs to Rotation policies. No executable plugins, parallel
entitlement engine, stock ledger or mailbox client was added.
