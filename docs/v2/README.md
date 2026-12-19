# ESDMS V2 upgrade — working area

Everything a new Claude/Codex session needs to continue the V2 upgrade without
chat history. Read in this order:

1. [CURRENT_STATUS.md](./CURRENT_STATUS.md) — where we are, what's next, blockers.
2. [MASTER_SPEC.md](./MASTER_SPEC.md) — the owner's full specification (verbatim).
3. [TRACEABILITY.md](./TRACEABILITY.md) — every requirement → phase → status → evidence.
4. [DECISIONS.md](./DECISIONS.md) — V2 architecture decisions and migration notes.
5. [OPEN_DECISIONS.md](./OPEN_DECISIONS.md) — company policy questions and external prerequisites.
6. [TESTING.md](./TESTING.md) — isolated test environment, commands, test reports.
7. [PHASE9_AUDIT.md](./PHASE9_AUDIT.md) — independent baseline, completion register and findings.

The repository-wide rules in [`AGENTS.md`](../../AGENTS.md) still apply and win
over anything here.

## Phase roadmap

| Phase | Scope (spec §) | Depends on |
|---|---|---|
| 0 | Environment isolation, baseline stabilization, CI, docs (§4) | — |
| 1 | PWA install experience, offline/update indicators (§5) | 0 |
| 2 | Module registry + lifecycle, dynamic roles, IT Manager authority, MFA/step-up, password recovery, Module Management UI, IT dashboard (§3, §6) | 0 |
| 3 | Attendance module (§7) | 2 (registry, roles) |
| 4 | Rotation/leave entitlement engine, request workflow, conversations (§8) | 3 (attendance feeds accrual) |
| 5 | Workforce dashboards, calendar, My Workforce (§9) | 3, 4 |
| 6 | Notifications extension + Action Center (§10) | 2, 4 |
| 7 | Reports & Exports Center (§11) | 2 (registry), 3, 4 |
| 8 | Backup & recovery (§12) | 2, 7 |
| 9 | Security review, regression, UI inspection, release prep (§15–§18) | all |

## Resume instructions (new session)

```bash
cd ~/Projects/ESDMS
git status --short --branch
git log -5 --oneline
cat docs/v2/CURRENT_STATUS.md            # exact next action is at the bottom
ops/local-postgres/cluster.sh test start  # isolated SCRAM test cluster (port 55432)
ops/local-postgres/cluster.sh dev start   # isolated dev cluster (port 55433)
(cd backend && npm ci && npm test)        # full regression, disposable DB
(cd frontend && npm ci && npm test && npm run lint && npm run build)
```

If the clusters don't exist on this machine yet, see [TESTING.md](./TESTING.md)
§"First-time setup". Never point tests at a shared or managed cluster: the
runner refuses one that hosts non-test databases.

The active V2 implementation is local. Resume in the existing checkout and
preserve local changes. X-07 holds external release operations until Render
deployment settings are verified and the owner authorizes the release.


## Independent Phase 9 evidence and operations

- [Requirements completion](REQUIREMENTS_COMPLETION.md), [security](PHASE9_SECURITY.md),
  [component audit](COMPONENT_AUDIT.md), [concurrency](CONCURRENCY_VERIFICATION.md).
- [Performance](PHASE9_PERFORMANCE.md), [PDF review](PHASE9_PDF_REVIEW.md),
  [expanded recovery](PHASE9_RECOVERY.md).
- [Company configuration](COMPANY_CONFIGURATION.md),
  [administrator and employee guide](ADMINISTRATOR_AND_EMPLOYEE_GUIDE.md),
  [component development](COMPONENT_DEVELOPMENT.md), [developer handover](DEVELOPER_HANDOVER.md).
- [Release/rollback plan](RELEASE_PLAN.md), [environment names](ENVIRONMENT_INVENTORY.md),
  [key custody](RECOVERY_KEY_CUSTODY.md), [external verification](EXTERNAL_VERIFICATION.md),
  [draft PR text](DRAFT_PULL_REQUEST.md).

Historical passing results do not verify a later changed revision. CURRENT_STATUS
and TESTING distinguish the final local run from production gates. No document
or command example authorizes a remote action while X-07 is open.
