# Developer handover

Begin with CURRENT_STATUS.md, then PHASE9_AUDIT.md, TRACEABILITY.md and the
immutable MASTER_SPEC.md. Preserve the current local feature branch, commits and
uncommitted work. Never substitute a clone of the older public remote.

The platform is a modular monolith with trusted manifests and backend gates.
COMPONENT_DEVELOPMENT.md is the integration checklist; COMPONENT_AUDIT.md lists
current ownership and lifecycle evidence. Security evidence, dependency residuals
and test targets are in PHASE9_SECURITY.md. CONCURRENCY_VERIFICATION.md separates
race invariants from benchmark throughput. Policy configuration belongs in the
existing HR/IT editors; COMPANY_CONFIGURATION.md identifies undecided semantics.

Use `npm test` in backend only after inspecting `.env.test` without printing
secrets and verifying the dedicated PostgreSQL cluster identity. The runner
creates a disposable database and rejects unsafe names, remote/redirected URLs
and clusters with unrelated databases. Some tests alter cluster roles, so a
localhost address alone is insufficient. Never run two backend suites concurrently.
Do not modify migrations during a complete suite. Frontend: `npm test`,
`npm run lint`, `npm run build`; run browser QA separately from heavy backend work.
Optional benchmark commands and datasets are in PHASE9_PERFORMANCE.md.

For this audit, private local harnesses are under `~/.esdms-pg/phase9.jipMOr5e/`.
Source PG is 55435, restore PG 55436, QA HTTP is 127.0.0.1:55439 without timers.
Verify current DB names/data directories and listener command before reuse.
Read the path pointer files rather than printing environment/key/cookie files.
PHASE9_RECOVERY.md records the fresh expanded restore and authorized downloads.
These are synthetic fixtures, not production credentials or reusable production
provisioning scripts. Do not remove the user's other applications or checkouts.

Permanent documents: RELEASE_PLAN.md, ENVIRONMENT_INVENTORY.md,
RECOVERY_KEY_CUSTODY.md, EXTERNAL_VERIFICATION.md,
ADMINISTRATOR_AND_EMPLOYEE_GUIDE.md and DRAFT_PULL_REQUEST.md. Final readiness is
recorded separately from local engineering progress. Nothing in these guides
clears X-07 or authorizes a push, PR, deployment, real account connection,
production key generation or MFA/schedule activation. Future Phase 10 requires
its own instruction; do not request Microsoft mailbox permissions now.
