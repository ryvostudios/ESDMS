# Module registry and lifecycle

ESDMS is a modular monolith. Every module, including platform components,
is declared once in trusted code and gets its lifecycle state from the
database. Nothing executable is ever uploaded or loaded from the database.

## Where things live

| Piece | File |
|---|---|
| Module manifest (one per module) | `backend/src/modules/<module>/<name>.module.js` (notifications: `backend/src/shared/notifications/notifications.module.js`) |
| Registry: list, rules, dependency check | `backend/src/shared/modules/module-registry.js` |
| State persistence | table `module_states` (migration `1787439000000_module-registry`), `module-state.repository.js` |
| Server enforcement | `moduleGate(id)` in `backend/src/app.js` + `authenticate()` for site rows (`module-gate.js`) |
| Background-job pausing | `pausedEntityTypes()` → `claimBatch()` in the outbox worker |
| Admin API | `GET /api/v1/cms/modules`, `POST /api/v1/cms/modules/plan`, `PUT /api/v1/cms/modules/states` |
| Client API | `GET /api/v1/modules` (effective states at the caller's site) |
| Client enforcement (display only) | `frontend/src/core/modules/*`, `ModuleGuard`, `NavList` |
| Admin UI | System Administration → Module Management (`ModuleManagementPanel.jsx`) |

## Manifest fields

```js
{
  id: "gate_pass",                 // stable; never rename
  name, description, category,
  status: "implemented",           // or "planned" (registry-only, NOT_IMPLEMENTED)
  core: false,                     // true = platform, can't be changed
  dependsOn: ["fleet"],            // modules it reads/writes through
  siteScoped: true,
  apiPrefixes: ["/gate-passes"],   // every mount gated in app.js (enforced by test)
  permissionPrefixes: ["gate_pass."], // each permission belongs to exactly one module (test)
  navigation: [{ label, path }],   // client paths; also drive page guarding
  configuration: [],               // CMS areas that configure it
  notifications: { entityTypes: ["GATE_PASS"] }, // outbox jobs paused with the module
  outstandingWork: { label, sql }, // in-progress count; blocks DISABLED while > 0
}
```

## States

| State | API reads | API writes | Navigation | Background jobs | Data |
|---|---|---|---|---|---|
| ENABLED | yes | yes | shown | run | kept |
| READ_ONLY | yes | 409 `MODULE_READ_ONLY` | shown, labelled | run (finish committed work) | kept |
| MAINTENANCE | 503 `MODULE_UNAVAILABLE` | 503 | hidden, page explains | paused (stay queued) | kept |
| DISABLED | 503 | 503 | hidden, page explains | paused (stay queued) | kept |
| NOT_IMPLEMENTED | — | — | none | — | — |

- **No row means ENABLED**, so every existing module stays enabled after the
  migration.
- **Site rows:** the effective state at a site is the most restrictive of the
  company-wide row and that site's row.
- **Timing:** states are evaluated per request, so a change applies
  immediately to existing sessions.
- **Public endpoints** (no login) see only the company-wide state. Site rows
  need the caller's site.

## Transition rules (server-side, in `planChanges`)

1. **Core and planned modules can't be changed.**
2. **Scope:** company-wide changes need company-wide administration authority
   (CEO or IT Manager). Other holders of `modules.manage` can
   change only their own site.
3. **Dependencies:** the whole resulting configuration must be coherent, for
   the company and for every site that has rows:
   - An ENABLED module needs every dependency ENABLED.
   - A READ_ONLY module needs every dependency ENABLED or READ_ONLY.
   - Nothing cascades silently. Related modules are changed together in one
     batch, which also handles the real cycle in the procurement chain
     (Demand final approval writes the IPO).
4. **In-progress work:** DISABLED is refused while the module has
   in-progress records (`outstandingWork`). READ_ONLY or MAINTENANCE stay
   possible, so open work is never stranded.
5. **Confirmation and audit:** every change needs `confirmed: true` and a
   reason. Changes are serialized by an advisory lock, applied atomically, and
   written to `governance_audit_log` as `MODULE_STATE_CHANGED`.

## Current dependency graph

```
fleet ← gate_pass
workforce ← leave, rotation, attendance, workforce_insights
  optional reads (no dependency): attendance → leave; rotation → attendance;
  leave → rotation (setup only), attendance (facts, holidays), workforce_insights (staffing thresholds)
  workforce_insights → attendance, leave, rotation (read models only)
material_catalog ← material_demand ⇄ ipo
material_demand ← procurement ← ipo ← delivery_challan ← receiving
```

The platform components (authentication, access_governance, organization,
system_administration, notifications) are always on.

## Dashboard widgets

Declare widgets in the manifest's `dashboard` array (`id`, `title`,
`permissions`, `requiresEmployee`, `scopes`, `optional`, `priority`,
`drillDown`, `quickActions`). Optionally map the id to a component in
`frontend/src/core/dashboard/widget-registry.js`; without one, the widget
shows its permitted links. See `DASHBOARDS.md`.

## Notifications, actions and jobs (Phase 6)

- **Events:** `<module>.notifications.js` exports `events`, imported by
  `shared/notifications/registry.js`.
- **Action providers:** `<module>.actions.js` exports `providers`, imported
  by `shared/actions/registry.js`. They replace the Phase 5 attention
  counters and the unused manifest `actions` arrays; the homepage attention
  panel is the Action Center summary.
- **Jobs:** add an entry to `shared/jobs/registry.js` with the owning
  module id; the runner skips it while that module is DISABLED or in
  MAINTENANCE.

See `NOTIFICATIONS.md`.

## Reports (Phase 7)

Report definitions are not manifest fields. A module exports `providers` from
`<module>.reports.js`, registered in `shared/reports/registry.js` (contract in
`REPORTS.md` §3). The Reports & Exports Center is its own module,
`report_center`, and can be switched off without affecting module exports.

## Adding a module (checklist)

1. **Code:** create `backend/src/modules/<name>/` and
   `frontend/src/modules/<name>/` as usual.
2. **Manifest:** write `<name>.module.js` and import it in
   `module-registry.js`. If it was listed as planned, remove it from
   `PLANNED`.
3. **Routes:** mount them in `app.js` as
   `app.use("/api/v1/<prefix>", moduleGate("<id>"), router)` and list each
   prefix in `apiPrefixes`.
4. **Permissions:** give them a prefix of their own, listed in
   `permissionPrefixes`. The registry test fails on any orphan permission.
5. **Navigation:** declare paths in `navigation`, and add the nav item in
   `frontend/src/app/layout/navigation.js`. Pages are guarded automatically by
   path.
6. **Dependencies and outstanding work:** declare `dependsOn` and
   `outstandingWork` honestly.
7. **Tests:** run `test/module-lifecycle.test.js`; its registry test covers
   the new module automatically.
