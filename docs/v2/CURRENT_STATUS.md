# ESDMS V2 — current status

_Update this file at every checkpoint. Keep it short._

| | |
|---|---|
| Active branch | `feature/esdms-v2-platform` (from `main` @ `03552e0`) |
| Completed | Phase 0 (`b8b6b4d`), Phase 1 (`da4d56c`), Phase 2A+2B module registry and lifecycle (see `git log`) |
| In progress | Phase 2C — dynamic roles and permission management |
| Push status | **Not pushed**: blocked by X-07 (Render settings unverified) |
| Last updated | 2026-12-09 |

## Phase 2A/2B results (module registry and lifecycle)

- **Registry:** 16 implemented modules (5 of them protected platform
  components) and 6 planned ones, each with a code-defined manifest. See
  `MODULE_REGISTRY.md` and V2-ADR-005.
- **Migration** `1787439000000_module-registry`:
  - `module_states` table, `modules.view`/`modules.manage` (granted to CEO),
    audit action `MODULE_STATE_CHANGED`.
  - Wired into provisioning, the runtime access contract, readiness and the
    reset tool.
  - Verified on a clean database (test suite) and on an upgraded one
    (49 → 50).
- **Server enforcement** on all 32 business mounts, immediate for existing
  sessions. Site rows are enforced too, and background jobs pause while a
  module is unavailable.
- **Client:** navigation hides unavailable modules and labels read-only ones;
  module pages explain why they're unavailable.
- **Module Management UI** in System Administration: draft a change, review
  its impact, give a reason, confirm.
- **Tests:**
  - Backend: `module-lifecycle.test.js` (9) and
    `xlsx-parser-reachability.test.js` (2).
  - Frontend: `modules.test.jsx` (4) and `ModuleManagementPanel.test.jsx` (2).
- **Browser (Chrome, 500px, production preview):**
  - The update notice reloaded into the new build.
  - Fleet alone → read-only was blocked with an explanation.
  - Fleet + Gate Pass → read-only was applied with a reason.
  - Drivers showed the read-only notice, and Add Driver was refused with a
    clear message.
  - Re-enabling worked, and all four changes appear in the audit history.

## Baseline follow-up

- **unzipper:** it's loaded at exceljs import but never exercised, because
  XLSX import uses the in-memory JSZip path. A guard test enforces that
  (V2-ADR-003).
- **Isolated clusters are unchanged.** The shared Homebrew cluster was not
  touched in Phase 2.

## Blockers

1. **Push (X-07).** I couldn't verify the Render settings: no Render CLI or
   API credentials here, and dashboard.render.com shows an error page in the
   automated browser. Per the owner's instruction, nothing is pushed until
   someone confirms that:
   - each ESDMS Render service auto-deploys only from `main`;
   - PR previews are off;
   - the Blueprint has no preview environments.
2. **Repository is public (X-02).** Recommendation below.

## Making the repository private (recommendation; not done)

1. **Before switching,** list everything that reads the repo anonymously:
   Render services (Render's GitHub App keeps working on private repos once
   it's granted access), any `git clone https://github.com/...` in scripts or
   servers, and badges or links.
2. **Grant access first.** In Render → Account → GitHub, make sure the Render
   GitHub App is installed on `ryvostudios` with access to `ESDMS`, then
   switch: GitHub → Settings → General → Danger Zone → Change visibility →
   Private.
3. **Re-verify** a manual Render deploy of `main` (or a "Sync Blueprint").
   Forks of a public repo stay public after the switch, so check that none
   exist (`gh api repos/ryvostudios/ESDMS/forks`).
4. **Update access.** Add the developer accounts that need it
   (`ashar-codes`) as collaborators with the least role that works. Enable
   branch protection on `main`: require a PR, CI green, and no force-push.
5. **GitHub Actions minutes:** private repos use the account's quota. CI is
   about 10 minutes per run.

## Exact next action

Phase 2C: dynamic roles.
- **Read first:** `roles`, `role_permissions`, capability bundles, overrides,
  `users.authorization.js` and every hardcoded role check (45 references).
- **Then design:**
  - custom roles that live alongside the protected system roles;
  - delegation ceilings: a grantor can only grant permissions they hold
    themselves and that aren't protected;
  - an Admin Lead template with no attendance permissions until Phase 3.
