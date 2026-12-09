# V2 architecture decisions and migration notes

The repository-wide decision log is `docs/DECISIONS.md`; this file records
decisions specific to the V2 upgrade. Format: context → decision → consequence.

## V2-ADR-001 — Isolated, password-authenticated PostgreSQL for tests and dev (Phase 0)

**Context.** The backend suite drops and recreates the cluster-wide
`esdms_runtime` role and checks that a wrong password is refused. On a shared
cluster with trust authentication, that harms other projects and one test can
never pass.

**Decision.**
- `ops/local-postgres/cluster.sh` creates private SCRAM clusters: `test` on
  port 55432 and `dev` on 55433.
- The disposable-DB test runner refuses any cluster that hosts non-test
  databases.
- The dev database is released with the real `db:release`, so local
  development runs as `esdms_runtime`.

**Consequence.** Tests can no longer reach a shared cluster by accident. The
failing auth test passes unchanged. CI uses a job-private `postgres:17` service.

## V2-ADR-002 — `pg_temp` last in `esdms_schema_migration_state` (Phase 0)

**Context.** DEFERRED_WORK #7: the SECURITY DEFINER function pins
`search_path = pg_catalog, public` without `pg_temp`, so `pg_temp` is searched
implicitly first. It isn't exploitable (the body only touches qualified
relations), but the platform audit had to carry a reviewed exception.

**Decision.** The new migration `1787438000000_schema-state-search-path`
sets `search_path = pg_catalog, public, pg_temp` with `ALTER FUNCTION`. It
doesn't change the function body, owner or grants. The platform audit
exception is removed.

**Consequence.**
- The expected migration level is now 49.
- Readiness requires a `db:release` on every environment, as for every
  migration.
- `down` is forward-only (it throws), matching recent migrations.

## V2-ADR-003 — Dependency advisory policy (Phase 0)

**Decision.**
- Apply `npm audit fix` without `--force` (semver-compatible lockfile updates only).
- Raise exact pins deliberately where the fix stays in the same minor line:
  `multer` 2.4.0 → 2.5.0 and `sharp` 0.35.4 → 0.35.6.
- Never accept an audit "fix" that is really a **downgrade** of a direct
  dependency (archiver → 0.19, exceljs → 1.7, nodemon → 3.1.11,
  vite-plugin-pwa → 1.1).

**Accepted residual advisories (reviewed 2026-12-09):**
- `unzipper` (high, zip-slip): pulled in by exceljs. Only exceljs's streaming
  `WorkbookReader` uses it; ESDMS reads XLSX with `workbook.xlsx.load(buffer)`
  (JSZip) and never extracts archives to disk. Not reachable.
- `archiver` → `archiver-utils`/`readdir-glob`/`glob`/`minimatch` (moderate):
  glob-based file collection. ESDMS appends in-memory buffers only and passes
  no user-controlled glob patterns.
- `nodemon` → `minimatch` (moderate): dev-only file watcher.
- Frontend `workbox-build`/`eslint` → `glob`/`minimatch` (moderate):
  build-time tooling only; nothing ships to the browser.

CI fails on critical advisories and prints the full report for review.

## V2-ADR-004 — PWA install and update UX (Phase 1)

- **One shared state module** (`frontend/src/shared/pwa/pwa-state.js`,
  `useSyncExternalStore`). It's initialised in `main.jsx` before the first
  render, because Chromium fires `beforeinstallprompt` once and early.
- **Honesty rules:**
  - Installed means standalone display mode or the browser's `appinstalled`
    event, nothing else.
  - An accepted native prompt shows "Installing…" until `appinstalled`
    arrives.
  - There is no auto-prompt: every prompt follows a click.
  - iOS/Safari get instructions and never a success claim.
- **Update mode changed from `autoUpdate` to `prompt`.** A waiting service
  worker activates only when the user clicks "Reload to update", so a
  half-filled form is never lost to a silent reload. The service worker's
  caching rules (`/api/` NetworkOnly, navigation-fallback denylist) are
  unchanged.
- **The offline banner states plainly that nothing loads or saves.** ESDMS
  has no offline data mode, and none was added.
- **No dependency added.**

## Migration notes

| Migration | Phase | Notes |
|---|---|---|
| `1787438000000_schema-state-search-path` | 0 | `ALTER FUNCTION … SET search_path`; metadata only, safe online, needs `db:release` |
