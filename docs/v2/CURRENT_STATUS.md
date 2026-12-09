# ESDMS V2 — current status

_Update this file at every checkpoint. Keep it short._

| | |
|---|---|
| Active branch | `feature/esdms-v2-platform` (from `main` @ `03552e0`) |
| Latest completed phase | **Phase 1** — PWA install experience (Phase 0 committed as `b8b6b4d`) |
| In progress | Phase 2 — module registry, dynamic roles, IT Administration Center |
| Last updated | 2026-12-09 |

## Phase 0 results

- **Isolated PostgreSQL:** SCRAM clusters `test` (port 55432) and `dev`
  (55433) via `ops/local-postgres/cluster.sh`. The test runner refuses
  clusters that host non-test databases.
- **Baseline explained:** the 893/894 failure was the shared Homebrew
  cluster's trust authentication (any password logs in). There were also 8
  role-cleanup failures when a dev DB shared the test cluster. No test was
  changed.
- **Backend:** 894/894 pass on the isolated cluster, at baseline and again
  after the migration and dependency updates.
- **Dev DB:** `db:release` run against the isolated dev cluster;
  `/api/v1/health` is ok and `/api/v1/health/ready` is `ready` with every
  runtime-boundary check true.
- **Dependencies:** `npm audit fix` (no `--force`), and multer 2.5.0 / sharp
  0.35.6. The residual advisories are accepted with reasons (V2-ADR-003).
- **Migration** `1787438000000_schema-state-search-path`
  (DEFERRED_WORK #7): `pg_temp` is now last. The expected level is 49.
- **Docs:** ARCHITECTURE §13, MODULES §2/§6 and the README tree corrected.
- **CI:** `.github/workflows/ci.yml` (backend with a private postgres:17,
  frontend tests/lint/build, critical-level audit). It has not run yet,
  because nothing is pushed.

## Phase 1 results

- **Install ESDMS** on the login page, the sidebar footer, the mobile drawer
  (below its header), the top bar user area and a new `/help` page.
- It uses the native `beforeinstallprompt` where the browser offers it and
  per-platform instructions otherwise (iOS, iPadOS, Android, Chrome, Edge,
  macOS Safari, Firefox).
- **Offline banner**, and an **update notice** using the service worker in
  `prompt` mode.
- **Frontend:** 428/428 tests (17 new), lint clean, build OK.
- **Browser check:** Chrome on a production preview build covered login
  install → instructions, sign-in, the help page, a 390px drawer and the
  offline banner. The service worker cache holds 0 `/api/` entries.
- **Pending:** device QA for the native prompt path and for iOS, Android and
  Safari.

## Blockers

1. **Push access (X-01).** The active `gh` account `ashar-codes` has read-only
   access to `ryvostudios/ESDMS`. The `ryvostudios` account, also signed in on
   this machine, has admin. Commits stay local until the owner confirms which
   identity to push with (or grants `ashar-codes` write access).
2. **Repository is public (X-02).** No secrets or real personal data found in
   tracked files or history. It does expose internal architecture and
   security runbooks. Owner decision; visibility not changed.
3. **Render auto-deploy (X-07)** can't be inspected from GitHub (no webhooks,
   deployments or environments visible). Commits carry `[skip render]`.

## Exact next action

Phase 2, step 1: the backend module registry.
- `backend/src/shared/modules/registry.js`: code-defined modules with id,
  name, category, status, dependsOn, core flag and mount prefixes.
- Migration for `module_states`, following the existing new-table pattern:
  `provision-db-roles.sql` grants/RLS/verification,
  `runtime-access-contract.js`, `schema-compatibility.js` and
  `db-privilege-boundary.test.js`.
- `moduleGate(id)` middleware mounted in `app.js` before each module router:
  read-only allows only GET/HEAD; disabled and maintenance answer 503 with a
  safe message; core modules can't be changed.
- Read API plus an IT-only state-change API with audit and dependency checks.
