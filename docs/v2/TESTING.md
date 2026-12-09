# V2 testing environment and reports

## Why isolated clusters

The backend suite (`db-privilege-boundary.test.js`) drops and recreates the
**cluster-wide** `esdms_runtime` role and asserts that a wrong password is
refused. On the shared Homebrew cluster (trust authentication on localhost) this:

- can break other local projects that use the same role, and
- makes the hostile-password test fail, because any password authenticates.

That was the cause of the original 893/894 baseline. It's environmental, not a
code defect, and the test is left unchanged.

`backend/scripts/run-tests-with-disposable-db.js` now refuses to run on any
cluster that hosts a database other than `postgres`, `eset_test` or
`esdms_test_*`.

## First-time setup

```bash
ops/local-postgres/cluster.sh test init   # port 55432, SCRAM, database eset_test
ops/local-postgres/cluster.sh dev init    # port 55433, SCRAM, database esdms_dev
```

Data and generated owner passwords live in `~/.esdms-pg/<name>/` (mode 600),
outside the repository.

`backend/.env.test` (gitignored):

```
NODE_ENV=test
DATABASE_URL=<output of: ops/local-postgres/cluster.sh test url>
JWT_SECRET=<openssl rand -hex 64>
JWT_EXPIRES_IN=8h
FRONTEND_ORIGIN=http://localhost:5173
APP_TIMEZONE=Asia/Karachi
STORAGE_DIR=./storage/test
```

Dev database with the real least-privilege boundary. Put the release-only
credentials in `backend/.env.release` (gitignored, never loaded by the API):

```
MIGRATION_DATABASE_URL=<output of: ops/local-postgres/cluster.sh dev url>
DATABASE_URL=postgresql://esdms_runtime:<pw>@localhost:55433/esdms_dev
ESDMS_RUNTIME_PASSWORD=<pw, 16+ chars>
```

Then:

```bash
cd backend && DOTENV_CONFIG_PATH=.env.release npm run db:release
```

`backend/.env` uses the same runtime `DATABASE_URL`, so the local API runs as
`esdms_runtime` and `/api/v1/health/ready` reports `ready`.

## CI

`.github/workflows/ci.yml` runs on pull requests and pushes to `feature/**`,
with three jobs:

- **Backend:** a `postgres:17` service (SCRAM by default, and the service is
  dedicated to the job), then `npm test`.
- **Frontend:** `npm test`, lint and build.
- **Audit:** `npm audit --omit=dev --audit-level=high` for both packages.

CI never deploys.

## Test reports

| Date | Branch @ commit | Backend | Frontend | Notes |
|---|---|---|---|---|
| 2026-12-09 | main @ 03552e0 | 893/894 on the shared Homebrew cluster (+8 role-cleanup failures caused by a dev DB on the same cluster) | 411/411, lint clean, build OK | Baseline. The remaining failure is trust auth. |
| 2026-12-09 | feature/esdms-v2-platform (Phase 0) | see CURRENT_STATUS.md | see CURRENT_STATUS.md | Isolated SCRAM clusters |
