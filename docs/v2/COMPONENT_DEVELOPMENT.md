# Adding an ESDMS component

ESDMS remains a modular monolith. Module definitions are trusted source code.
Use Attendance as a small integration example and Procurement as a scoped
financial example. Never register a demonstration module in the live registry.

## Implementation sequence

1. Document the business boundary and data classification. Decide which records
   the module owns and which existing module service interfaces it consumes.
   Company Mail, Calendar and Company Files require separately approved designs.
2. Place backend code in `backend/src/modules/<id>/` and frontend code in
   `frontend/src/modules/<id>/`. Keep routes/controllers thin, transactions in
   services, parameterized queries in repositories and presentation in pages.
3. Add `<id>.module.js`. Declare stable `id`, name, category, description,
   implemented/planned status, `core`, `siteScoped`, real `dependsOn`, API and
   permission prefixes, navigation, configuration, notification entity types,
   dashboard definitions and a scoped `outstandingWork` count when needed.
   Review `attendance.module.js` and `rotation.module.js` for optional dependency
   behavior. A convenience read does not justify a hard lifecycle dependency.
4. Import the manifest in `shared/modules/module-registry.js`. Do not accept
   manifests, route code or SQL from administrator input. Add business mounts
   in `app.js` through `moduleGate(id)` before the router. Router authentication,
   password-change requirements and action permissions are still required.
5. Add permissions in a new forward-only migration. Each prefix has exactly one
   owner. Avoid broad default grants. Use effective permissions with explicit
   DENY precedence. Resolve site/department scope before reads and recheck
   current locked records before writes. Confidential fields need separate
   projection and export authority. Administrative authority grants no business
   data entitlement.
6. Add schema constraints, foreign keys and justified indexes. Update
   `scripts/provision-db-roles.sql`, `shared/db/runtime-access-contract.js`,
   `schema-compatibility.js`, operational reset classification and their tests.
   Append-only histories receive SELECT/INSERT without UPDATE/DELETE. Verify
   both a clean install and an upgrade under the restricted runtime identity.
7. Register frontend routes in `app/routing/AppRoutes.jsx` and navigation through
   the established shared definitions. Use current module and permission guards.
   Include deep links, empty/denied/loading/error states, keyboard labels,
   unsaved-form handling and mobile layout. Configurable navigation is only
   presentation. API access remains authoritative.
8. Add module-owned notification definitions to the existing notification
   registry. Use minimal approved payloads, current recipient authorization and
   stable deduplication keys. Register actionable entries through Action Center
   providers and dashboard widgets through the existing registries. Jobs must
   pause safely on unavailable modules and retry idempotently.
9. Register report providers with `shared/reports` using the existing report
   envelope, filters and workbook builders. Reuse authoritative calculations.
   Apply scope and financial field ceilings before generation. Test combined
   export, archive selection and hidden workbook content for disclosure.
10. Store private files through the routed storage service. Verify actual file
    type, bounded size and decoded dimensions. Add all persistent references to
    backup `FILE_REFERENCES`, runtime contracts and recovery coverage. Never
    expose storage paths or serve a private bucket publicly.
11. Keep configuration structured, bounded and versioned with optimistic locks,
    step-up for protected changes and transactional governance audit. Do not
    store executable scripts, arbitrary SQL, CSS or HTML.

## Acceptance evidence

Run module tests and `module-lifecycle.test.js` on the guarded disposable test
cluster. Cover ENABLED, READ_ONLY, MAINTENANCE and DISABLED with direct API calls,
existing sessions, retained records, re-enabling and pending jobs. Invalid
coordinated dependency changes must fail without silently disabling anything.

Test own/other employee, department and site, explicit DENY, custom roles,
privileged technical users, confidential exports, mass assignment and ID
substitution. Concurrent decisions must preserve invariants under row/advisory
locks and unique constraints. Retries must not duplicate charges or issuance.

Run frontend regression, lint and production build, then browser checks separately
from heavy backend tests. Exercise 390/768/1280/1440px, supported narrow layouts,
keyboard focus and light/dark surfaces. Preserve issued documents under new
configuration. Add synthetic restore evidence and document external prerequisites.

Update `MODULES.md`, the module specification, `TRACEABILITY.md`, `TESTING.md` and
`CURRENT_STATUS.md`. Create a small local Git checkpoint. Release approval is a
separate gate and no guide instruction authorizes pushing or deployment.
