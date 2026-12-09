# ESDMS V2 — current status

_Update this file at every checkpoint. Keep it short._

| | |
|---|---|
| Active branch | `feature/esdms-v2-platform` (from `main` @ `03552e0`) |
| Completed | Phase 0 (`b8b6b4d`), Phase 1 (`da4d56c`), 2A/2B (`67bbfa9`, `e1ccb9c`), 2C (`c8c5253`), 2D (`07b1d0a`), 2E MFA/step-up/recovery (see `git log`) |
| In progress | Phase 2F — IT Administration overview, maintenance notice; then 2G verification |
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

## Phase 2C results (dynamic roles)

- **Migration** `1787440000000_custom-roles`: the 8 existing roles become
  protected read-only system roles, plus field audience, site ownership and
  audit actions. Verified on a clean database and an upgraded one (50 → 51).
- **Roles & Permissions** area in System Administration:
  - list, search, templates, duplicate, archive/restore;
  - grouped and searchable checklist with "select all I can grant", where
    non-grantable and protected permissions show their reason;
  - people with the role, effective preview (DENY shown), history.
- **Ceilings** reuse `canDelegatePermissions`. `roles.manage` is reserved and
  CEO-delegated; `roles.view` goes to CEO, HR and UM. Defaults widen nobody.
- **Field visibility** now follows `field_audience` instead of the HR/UM
  role names, with an exact mapping for existing roles.
- **Tests:** backend 912/912 (`custom-roles.test.js`: 7); frontend 436/436
  (`RolesPanel.test.jsx`: 2).
- **Browser (Chrome, 500px):** created "Admin Lead" from its template. It
  appeared in the list with an audit entry.

## Phase 2D results (IT Manager authority)

- **Migration** `1787441000000_it-manager-authority`: a protected
  administration-only `IT_MANAGER` role, the request/approve permissions,
  and the `it_authority_requests` table, wired into provisioning, readiness
  and the reset tool.
- **Workflow:** HR requests and the CEO approves, rejects or revokes.
  Nobody acts on their own account. Each grant signs out the target's
  sessions. Everything is audited.
- **Bootstrap:** the one-time script `npm run user:bootstrap-it-manager`.
- **Authority:** the IT Manager administers company-wide through
  `hasCompanyWideAdministration()`. It gets no business data, and it can't
  touch the CEO, other IT Managers or IT authority itself. Its delegation
  breadth is open decision P-15.
- **Tests:** backend 916/916 (`it-authority.test.js`: 4); frontend 438/438
  (`ItAuthorityPanel.test.jsx`: 2).
- **Browser (500px):** request → approve → listed as the current IT
  Manager.

## Phase 2E results (MFA, step-up, recovery)

- **Migration** `1787442000000_privileged-security`: tables `user_mfa` and
  `password_recovery_tokens`, plus the recovery and MFA-reset permissions
  (CEO, IT Manager).
- **TOTP MFA:** standard library only, RFC vectors verified. Secrets are
  sealed with `SECURITY_MASTER_KEY`; replay-protected; 10 single-use
  recovery codes.
- **Sign-in:** MFA accounts get a challenge, then a session after the code.
- **Step-up:** guards modules, roles, IT authority, recovery and MFA resets.
  The client prompts and retries once.
- **Recovery:** the owner sets their own password through a single-use link
  delivered in the URL fragment. An MFA owner's own code is required.
  CEO/IT accounts are recoverable in the app only with MFA. Sessions are
  revoked, notices sent, everything audited and rate-limited.
- **Bug caught in the browser and fixed:** the step-up dialog stole focus
  because of an unstable `onClose`. A regression test now covers it.
- **Tests:** `privileged-security.test.js` (6), `security.test.jsx` (4).
  See the 2E commit for the full-suite numbers.
- **Browser:** MFA enrollment (QR, recovery codes); step-up prompt with
  password + code, then the module change retried; two-step sign-in;
  `/recover` invalid link.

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

- **Phase 2F, IT Administration Center:**
  - a System overview area with real values only: revision, readiness,
    migration level, storage provider, outbox pending/failed/uncertain,
    module state counts, recent security events, warnings (no IT Manager,
    CEO/IT without MFA, MFA key missing, backups not implemented);
  - a company-wide maintenance notice banner (CMS content key);
  - navigation ordering stays deferred (module visibility already covers
    hiding).
- **Phase 2G:** full verification and the Phase 2 report.
