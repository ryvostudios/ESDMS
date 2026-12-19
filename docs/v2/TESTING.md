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
`esdms_test_*`. In provided mode the checked target is `DATABASE_URL`. In
disposable mode `TEST_DATABASE_ADMIN_URL`, if set, supplies the anchor for the
new test database. Use a PostgreSQL URL without query parameters or fragments.

**Tests that need their own database** (for example, migrating to an older
baseline) use `test/support/temporary-database.js`. It creates a uniquely named
`esdms_test_<label>_…` database on the same cluster as the runner's
`DATABASE_URL`, after re-checking on its own connection that the URL names a
local test database and that the cluster hosts only test databases. It drops
only the database it created, re-checking first. Both checks live in
`scripts/test-database-safety.js`, shared with the runner. Isolation is proven
by the cluster's contents, never by its port, so the same code works on the
local isolated cluster (port 55432) and on CI's ephemeral service (port 5432).

`test/database-isolation-guard.test.js` fails if any test or script contains a
literal PostgreSQL URL, a literal `connectionString`, or `CREATE`/`DROP
DATABASE` outside the reviewed places it lists.

*Corrected 2026-12-12:* `demand-draft-delete-upgrade-boundary.test.js`
(written before V2) connected to `postgresql://localhost:5432` with no
password. On developer machines that is the shared Homebrew cluster, so every
full local run created and dropped a temporary `eset_upgrade_boundary_<pid>`
database there (none was left behind, and no other data was touched). It now
uses the helper above. No other test or script connected outside the runner's
database.

Phase 9 independently re-ran the backend baseline from an immutable Git archive
of `cf29909`. The dedicated 55435 SCRAM cluster yielded 1,020 passing tests,
zero failures and zero skips. Baseline frontend results, lint failure and
subsequent fix are recorded in [PHASE9_AUDIT.md](PHASE9_AUDIT.md).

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
- **Frontend:** `npm test`, lint and build, with job-level test values for
  `VITE_API_URL` (an unreachable loopback address; tests mock every request
  and this build is never deployed), `VITE_APP_TIMEZONE` and
  `VITE_BUILD_REVISION`, because a clean checkout has no `.env`.
- **Audit:** the full `npm audit` report for review, failing only on critical
  advisories (`--audit-level=critical`; backend `--omit=dev`).

CI never deploys.

## Test reports

| Date | Branch @ commit | Backend | Frontend | Notes |
|---|---|---|---|---|
| 2026-12-09 | main @ 03552e0 | 893/894 on the shared Homebrew cluster (+8 role-cleanup failures caused by a dev DB on the same cluster) | 411/411, lint clean, build OK | Baseline. The remaining failure is trust auth. |
| 2026-12-09 | Phase 0 (`b8b6b4d`) | 894/894 | 411/411 | Isolated SCRAM clusters |
| 2026-12-09 | Phase 1 (`da4d56c`) | 894/894 | 428/428 | PWA install/update/offline |
| 2026-12-09 | 2A/2B (`67bbfa9`, `e1ccb9c`) | 905/905 | 434/434 | Module registry + lifecycle |
| 2026-12-09 | 2C (`c8c5253`) | 912/912 | 436/436 | Custom roles |
| 2026-12-09 | 2D (`07b1d0a`) | 916/916 | 438/438 | IT Manager authority |
| 2026-12-09 | 2E (`b2fe8c2`) | 923/923 | 442/442 | MFA, step-up, recovery |
| 2026-12-09 | 2F/2G | 925/925 (clean rerun) | 443/443 | One run under heavy parallel load (browser checks, dev API, preview) had 1 transient `pg-pool` connection timeout in `workforce-import.test.js`; the file passes alone, and the clean rerun is recorded in the commit |

| 2026-12-09 | Phase 2 follow-up (`050e79c`) | 928/929 → deliberate `/auth/me` contract update, re-run 15/15 | 443/443 | Delegation classes, MFA policy |
| 2026-12-09 | Phase 3 Attendance | 946/946 (clean full run, no parallel load) | 448/448, lint, build | `attendance.test.js` (13), `attendance-reports.test.js` (4), `attendance.test.jsx` (5) |
| 2026-12-10 | Phase 4 follow-up + Phase 5 Dashboards | 986/986 (clean full run, servers stopped) | 468/468, lint, build | `entitlement-lifecycle.test.js` (4, found 3 defects, fixed), `dashboards.test.js` (11), `dashboards.test.jsx` (9). Deliberate updates: CMS area count 14 → 15; lifecycle batch includes Workforce Insights; the dashboards suite retires its synthetic IT Manager |
| 2026-12-10 | Phase 8 Backup, Recovery and Scheduling | 1020/1020 | 481/481, lint, build | `backup.test.js` (10: encryption, full backup and isolated restore, PARTIAL on a missing file, worker and leases, archive identity, scheduler incl. concurrency/DST/retry/signed tick, retention, administration, mocked cloud destinations), `BackupPanel.test.jsx` (3). Deliberate pin updates: CMS areas 16 → 17, connections 2 → 3 (OneDrive), system roles + ARCHIVE_SERVICE, reset classification |
| 2026-12-09 | Phase 4 Rotation & Leave | 971/971 (clean full run after browser checks; servers stopped) | 458/458, lint, build | `rotation-entitlements.test.js` (12), `leave-requests.test.js` (13), `leave.test.jsx` (12), `rotation.test.jsx` (4). Three exact pins updated on purpose (self-service permissions; Leave in maintenance in the lifecycle batch); six ADV-P1-03 leave-tab tests moved to `leave.test.jsx` with the same guarantees |

## Browser verification (Chrome via the Claude-in-Chrome extension; production preview build; synthetic dev data)

- **Phase 1:** login install → instructions dialog; help page; 390px drawer; offline banner; the service worker cache holds no `/api/`.
- **2B:** a blocked dependency is explained; Fleet + Gate Pass read-only; read-only notice; Add Driver refused; re-enable; audit history.
- **2C:** an "Admin Lead" role created from its template at 500px.
- **2D:** HR-style request → CEO approval → IT Manager listed.
- **2E:**
  - MFA enrollment (QR, 10 recovery codes); the step-up prompt, then the module change retried; MFA sign-in; `/recover` invalid link.
  - **Found and fixed:** the step-up dialog stole focus.
- **2F:**
  - System Overview at 500px and in a 1280px iframe (3-column grid, sidebar visible, no overflow).
  - Module Management, Roles, Password Recovery & MFA and Security pages at 1280px (no overflow, no errors).
  - The maintenance notice appears in the app shell and on sign-in.
- **Window sizing:** the automation window couldn't be resized below or above 500px, so desktop layouts were checked in a same-origin 1280px iframe, which applies the same CSS media queries.
- **Phase 3 (desktop 1440px live; 390px and 768px in same-origin iframes):**
  - Daily sheet with six synthetic employees: tapped Absent and Leave, then "Mark remaining present" through the in-app confirmation (4 marked).
  - Review & finalize showed Present 4 / Absent 1 / Leave 1 and saved 6 changes first; the sheet then read "Finalized" and draft saving was gone.
  - My Attendance calendar showed the day as Present, with December 2026 laid out correctly.
  - The overview showed finalized counts and 8 missing earlier sheets (correct: enrolled from 1 December).
  - The monthly register downloaded as XLSX (200).
  - No horizontal overflow at 390/768px; status buttons are 44px.
  - **Found and fixed:** browser-native `window.confirm` prompts replaced with the in-app confirmation dialog.
- **Phase 4 (desktop 1440px live; 390px and 768px in same-origin iframes; synthetic HR, UM and employee logins on the isolated dev DB):**
  - HR configuration seeded through the real API:
    - a synthetic policy (named "example");
    - SYN-002 enrolled, with a confirmed 3-day opening balance;
    - a synthetic working-day leave category with a 12-day allocation.
  - Employee → My Workforce → Leave:
    - balance card showed 12 days and its expiry;
    - the live preview for Mon–Thu showed 4 days deducted, 12 available and 8 left;
    - submitted, with a confirmation, and the request showed "Awaiting review".
  - HR → Leave Review:
    - entitlement and expiry were shown;
    - transferred to the synthetic UM with an internal note; the reviewer list offered only eligible reviewers;
    - after the transfer, HR kept oversight but had no decision buttons.
  - UM → approved with a note: 8 available, 4 booked.
  - Back as the employee (API checks): status APPROVED; the internal note was absent from the response; the timeline read SUBMITTED → TRANSFERRED → APPROVED; the approval notification carried no reason text.
  - Rotation tab: 3 days available, progress 0/26, expiry warning, plain-English explanation and history.
  - Rotation Policies: example notice and a working simulator (26 present → 4 days).
  - Five leave and rotation reports downloaded as XLSX (200).
  - No horizontal overflow at 390 or 768px on My Workforce Leave/Rotation, Leave Review (with detail), Leave Settings (all tabs) or Rotation (all tabs). The existing My Workforce tab strip scrolls horizontally by design.
  - No console errors.
  - **Found and fixed:** misaligned textarea row in the request form; the staff view showed employee-facing status help.
- **Phase 5:**
  - **Setup.** Synthetic employee, Admin Lead, HR, Upper Management, CEO (signed in through its two-step verification) and IT Manager on the isolated dev DB. Measured in same-origin iframes at 390, 768, 1280 and 1440px; the automation window itself stays 500px.
  - **Homepage by role:**
    - employee: personal widgets only;
    - Admin Lead: today's attendance sheet right after attention;
    - HR: overview, setup, review and who's away;
    - Upper Management: overview, review and calendar, with Setup access-denied;
    - CEO: all 16 widgets;
    - IT Manager: administration only, with no HR or workforce data.
  - **Layout:** no horizontal overflow and no errors on Home, Overview, Calendar, Setup or Dashboards settings at any measured width. The calendar shows an agenda on phones.
  - **Module states:**
    - Attendance off: the Admin Lead's attendance widgets disappear, the Overview shows "attendance unavailable" (not unmarked) with no attendance section, and rotation reports accrual paused.
    - Leave off: the leave widgets disappear, rotation keeps working, and leave figures show as unavailable (null, not zero).
    - Both re-enabled afterwards.
  - **Console:** no errors.
  - **Found and fixed:**
    - the export buttons sat in the header row (moved to their own row);
    - the Admin Lead's attendance widget was ordered after personal widgets (widget priority added);
    - "Available 0" department label was misleading next to expected availability (relabelled).
- **Not covered:** real iOS/Android/Safari devices, and the native install prompt.

- **Phase 6 (production preview build; isolated dev DB; synthetic accounts):**
  - **Setup.** New synthetic `proc.dev` (employee with explicit pricing and
    purchasing grants; CEO is the only default holder) and `guard.dev`
    (GATE_GUARD) on the dev cluster; two synthetic gate passes (one awaiting
    approval, one vehicle overdue back); `npm run jobs:run -- gate_pass.overdue-returns`
    sent one overdue notice (correct: no approver role exists at the dev site).
    Sessions were opened by a temporary local helper so no password or token
    entered the browser transcript; it was deleted afterwards.
  - **HR:** homepage attention, announcements widget and bell badge; Action
    Center; drafted and published a synthetic announcement (markup shown as
    text); bell panel with titles, summaries and unread markers; settings
    page honest about push ("not set up on this server") with required
    notices "Always on". Signed out through the UI.
  - **Gate Keeper:** Action Center shows the overdue vehicle with its real
    due date and links to the guard's own gate pass page.
  - **Procurement:** empty Action Center; pricing, IPO and receiving
    providers ran with no errors.
  - **Employee:** announcement widget; opening a notice from the bell marked
    it read (4 → 3) and opened My Workforce → Leave. Notification
    Management refused (API 403, page "Access denied").
  - **Admin Lead:** Action Center lists today's sheet and the five earlier
    unfinalized days; the link opens the sheet on that day. A notice link to
    a gate pass the account can't view shows "Access denied" (the linked
    page enforces authorization).
  - **Upper Management:** homepage, Action Center (3 providers, no errors),
    company-only publishing section on Announcements.
  - **IT Manager:** Notification Management shows In-app Configured, Push
    Not configured, WhatsApp Simulated, Email Not available, real 7-day
    counts, job runs and the catalog. A company default was changed and
    reverted through the UI; both changes were audited
    (`NOTIFICATION_DEFAULTS_CHANGED`, actor IT Manager).
  - **CEO** (signed in through two-step verification): 16 providers, no
    errors (no gate pass permissions on dev, so no gate pass items);
    company and technical announcement types; Notification Management.
  - **Widths:** `/`, `/actions`, `/notifications`, `/announcements` and
    `/settings/notifications` (plus `/cms/notifications` for IT Manager and
    CEO, and the dated attendance sheet for the Admin Lead) had no
    horizontal overflow at 390, 768, 1280 and 1440px for all eight roles.
  - **Found and fixed:**
    - the attention count added issue kinds (11) instead of employees (6);
    - publishers received their own announcement;
    - attendance-sheet actions showed an invented time ("since … 05:00")
      and raw ISO dates; they now show the sheet date as the due date;
    - the attendance sheet ignored `?date=`, so the Action Center link and
      the missing-sheet notice opened today instead of the missing day;
    - job statuses wrapped mid-word in the admin tables.
  - **Push** was not tested in a browser or on a device (no VAPID keys).
- **Phase 6 synthetic load (T-01):** `npm test -- test/perf/synthetic-load.perf.js`;
  results in NOTIFICATIONS.md §11.

- **Phase 7 (Reports & Exports; production preview build; isolated dev DB):**
  - **HR:** catalogue shows Workforce, Attendance, Leave, Rotation, Insights
    and Notifications only. Monthly register configured (site, period) and
    downloaded through the real button (14 KB XLSX).
  - **All-or-nothing:** a combined export with a report missing its
    required site was refused and nothing downloaded; after choosing the
    site, the combined workbook downloaded.
  - **History:** listed the export, the refusal and the combined workbook,
    with resolved filters and row counts.
  - **Employee:** My reports listed; "My leave balances" downloaded.
  - **IT Manager:** only Administration, Security and audit, and
    Notifications. Accounts and effective permissions downloaded as a ZIP;
    selection saved and listed.
  - **Downloads** were intercepted in the page (name, size, type recorded)
    so no files were written to the Downloads folder.
  - **Widths:** `/reports` had no horizontal overflow at 390, 768, 1280 and
    1440px for HR, employee and IT Manager.
  - **Found and fixed:** a missing required filter said only "Some filters
    are invalid" (now "Choose a site."); the settings panel scrolled away on
    long lists (now sticky on desktop).
  - **Workbook inspection:** every registered report (105) was generated and
    opened programmatically (`report-center.test.js`), plus structure, cell
    types, panes, filters, print setup, legend and formula-injection checks
    for representative reports.
  - **Microsoft Excel:** opened a generated register through AppleScript
    without an error, but the automated PDF export failed and no visual
    review in Excel was completed (T-05). LibreOffice isn't installed.
- **Phase 8 (8N):** Chrome, Vite dev server with synthetic dev data,
  measured in same-origin iframes at 390/768/1280/1440 px (the window
  can't be resized): no horizontal overflow; rows wrap their buttons under
  the text at 390 px (fixed during the check). IT Manager sees the panel
  without recovery downloads; HR and Upper Management get "Access denied"
  and 403 from the API; an employee has no System Administration link and
  gets 403. CEO not checked in the browser (dev account needs a two-step
  code). A stale service worker from an earlier preview build had to be
  unregistered on localhost:5173 first.
- **Phase 8 drill (8L):** BACKUP.md §13. **Push (8M):** protocol-level
  only (BACKUP.md §14); Chrome's permission prompt was left unanswered.
- **Phase 8 Excel (T-05):** samples prepared, not visually inspected.
- **Phase 7 performance (7H):** `npm test -- test/perf/synthetic-load.perf.js`;
  results in REPORTS.md §8.

## Phase 2G verification matrix

| Required check | Evidence |
|---|---|
| Gate Pass works while unrelated modules are off | `module-lifecycle.test.js`: workforce/leave/rotation disabled → gate pass created (201), catalog readable |
| Workforce works while Gate Pass is off | `module-lifecycle.test.js`: Gate Pass in maintenance → `/employees`, `/drivers`, `/demands` 200; site-disabled Gate Pass → `/employees` not 503 |
| Procurement and Receiving intact | Every existing procurement/IPO/DC/receiving suite passes unchanged (full backend run) |
| Disabled modules refuse direct API calls | `module-lifecycle.test.js`: 503 `MODULE_UNAVAILABLE` with and without a session; registry test proves every business mount is gated |
| Read-only refuses changes | `module-lifecycle.test.js`: GET 200, POST 409 `MODULE_READ_ONLY`; browser: Add Driver refused |
| Re-enabling restores preserved records | `module-lifecycle.test.js`: the same gate pass id returns after re-enable |
| Dependencies are handled safely | `module-lifecycle.test.js`: no silent cascade (409 + nothing applied); coherent batch accepted; procurement-chain cycle; in-progress work blocks DISABLED |
| HR can't escalate to IT | `it-authority.test.js`: HR can't approve, can't grant `modules.manage`, can't assign IT_MANAGER (400); `custom-roles.test.js`: HR can't include `roles.manage`/`users.*`/`employees.account.*` |
| UM can't grant beyond delegated authority | `custom-roles.test.js`: UM refused `employees.update`, `workforce.all_sites`; `company-governance-alignment.test.js` unchanged and green |
| IT recovery can't be silent impersonation | `privileged-security.test.js`: the IT-started CEO recovery can't be completed without the CEO's own code; no endpoint reveals or sets passwords; notices + audit |
| Existing roles and users keep their intended permissions | All pre-existing governance/workforce/gate-pass suites green. Additive grants only: CEO (modules.*, roles.*, it_authority.*, security.*), HR (roles.view, it_authority.request), UM (roles.view) |
| Database runtime boundary intact | `db-privilege-boundary.test.js`, `readiness-serving-contract.test.js`; dev `db:release` verification after every migration |
| Migrations on clean and upgraded databases | Clean: every test run migrates from zero. Upgraded: dev DB released after each migration (49→50→51→52→53→54); scratch-DB checks for 49→50 and 50→51 |
| Desktop and mobile administration | Browser checks above (500px live, 1280px iframe) |


## Independent final continuation verification — 2026-12-11

Latest production source includes `8e23221` exact event cursors, `b821e47` large
attendance batches, `e0eaf01` safe backup report/predicate and earlier security
and dependency fixes. Test checkpoint `4daea30` adds lifecycle/PDF evidence.

| Executed command / check | Actual result |
|---|---|
| `cd backend; npm test` | 1,044/1,044 passed, zero failed/skipped/cancelled, 451.864987 s |
| `cd frontend; npm test -- --run` | 488/488 in 81 files, 16.57 s |
| `cd frontend; npm run lint` | Passed |
| `cd frontend; npm run build` | Passed; generated 27 precache assets, 1,432.62 KiB; existing bundle-size warning remains |
| Backend/frontend `npm audit --json` | 8/4 moderate findings respectively, zero high/critical; exit 1 reflects documented advisories |
| Exact timestamp regression | Rotation suite 14/14 passed |
| Lifecycle + 40 MiB backup diagnostic | 15/15 passed |
| Fixed 2,000-employee workflow benchmark | 3/3 passed, 32.15 s; detailed sample timings in PHASE9_PERFORMANCE |
| Latest restored API/download rerun | 56 API checks and 7 SHA-256 downloads passed |
| Redacted all-history secret scan | Four previously reviewed synthetic fixture findings; no values printed |

The preceding full backend attempt passed 1,042/1,043: its sole failure was a
stale test expectation of schema 66 after the intentional level-67 migration.
The assertion was updated to the actual required level, without weakening runtime
security or bypassing any failed test. The fresh complete run above supersedes it.
The earlier interrupted workflow diagnostic exposed the exact timestamp defect;
it is explicitly a failed diagnostic, not counted among successful benchmarks.

Every complete backend invocation creates a guarded disposable database and runs
all forward migrations. Upgrade evidence includes source 60→66 and later 66→67;
source identity/database/directory and 67-row ledger were rechecked. The restored
copy is 67 and passed current restricted-runtime readiness/API checks. Direct
runtime access to pgmigrations is deliberately denied. No owner privilege was
added to the application to simplify these checks.

Final browser evidence is recorded separately after resource-intensive suites.
Native Excel, physical devices/Safari, actual push and live providers remain open
unless EXTERNAL_VERIFICATION.md records genuine external evidence.


Optional confirmed-enrollment benchmark also passed 3/3 in 41.47 s with
`PERF_WORKFLOWS=1 PERF_ROTATION_EMPLOYEES=2000 PERF_EMPLOYEES=2000` and diagnostic
GC enabled. Exactly 4,000 earned lots for 2,000 confirmed synthetic enrollments;
overlap retry created zero. It ran after the complete regression, before browser
QA, on a new disposable database. Performance-only harness changes do not alter
production application behavior.


The first final browser sweep was rejected: the default frontend `.env` points
to the ordinary localhost:3000 API, while the isolated QA API is 55439. Successful
API sign-in in the harness did not establish authenticated frontend navigation.
No redirected route was counted as acceptance. The QA artifact was rebuilt with
`VITE_API_URL=http://127.0.0.1:55439/api/v1 npm run build` (passed), without editing
the user's environment files. The resumed harness also asserts the cookie works
and refuses unexpected protected-route sign-in redirects. Final browser results
below supersede that invalid sweep; this was harness configuration, not a relaxed
application authentication rule.


Final configured Chrome results: **125 route/role + 30 responsive observations**,
320/390/768/1280/1440px, zero page errors, overflow or throttling. The mobile menu
opened correctly. Three additional control observations cover HR threshold
(default/invalid/default-draft/history/keyboard at 390/1440) and explicit DENY HR.
A shared context used the actual CEO Log out button and actual employee sign-in
form; retained old cookie returned 401, next user self-view 200/directory 403,
zero cached API responses. Selector timeouts before selecting Policies/using the
actual login input identifiers are harness failures, not application test passes.
Final control rerun passed without page exceptions.

Private scripts: `browser-review-final.mjs`, `final-ui-controls.mjs`; final JSON
artifacts are in the review directory named in CURRENT_STATUS.md. Chrome used
separate controlled contexts; ordinary browser profiles, Excel documents and
unrelated applications were untouched. This does not establish Safari, physical
mobile, native Excel or actual push delivery.


Post-final-documentation redacted history scan returned five findings: the same
four synthetic fixtures and one generic-key false positive in ordinary provider
checklist prose (EXTERNAL_VERIFICATION.md, `c73bd0c`:53–54). Inspected without
printing any secret; no actual credential value is present there, no rule was
suppressed and no history was rewritten.
