# Open company decisions and external prerequisites

Nothing here is invented policy. Where code needs a value before the company
decides, it ships as **configuration with no official default**, and the item
stays open here until the owner answers.

## A. Company policy decisions

| ID | Question | Needed by | Current handling |
|---|---|---|---|
| P-01 | Official rotation formula: eligible working days per cycle and rotation days earned (spec example 26 → 4 is illustrative only) | Phase 4 | Implemented as HR configuration (versioned policies, simulator). No policy seeded; no accrual until a policy is assigned **and** the opening balance is confirmed (zero allowed). |
| P-02 | Do leave, absence, off-duty days, public holidays and half days count toward rotation eligibility? | Phase 4 | Implemented: per-policy credit (0, ½ or 1 day) for each attendance category. Suggested starting values only: Present 1, Half day ½, everything else 0. |
| P-03 | Completed-cycle only, or proportional accrual? And the rounding rule if proportional | Phase 4 | Completed-cycle only. Proportional is refused with an explanation until the company confirms a rounding rule. |
| P-04 | Does entitlement expire one year after the earned date or on the calendar anniversary (and what about 29 Feb)? | Phase 4 | Implemented: per-policy/category months (default 12, blank = never). Expiry = earned date + N months, day clamped (29 Feb + 12 → 28 Feb); usable through the day before. Confirm. |
| P-05 | Which leave categories, allowances and year basis apply (and which must NOT expire)? | Phase 4 | Implemented as configuration; nothing seeded. Categories without rules behave as before (unmetered). |
| P-06 | Opening rotation/leave balances for existing employees (source and cut-over date) | Phase 4 go-live | Implemented: per-employee entry and Excel import, each with its real earned/expiry dates, source and reason. Pre-V2 rotation ledger entries are kept and flagged "needs reconciliation" until HR confirms the opening balance. |
| P-19 | On a rotation policy change, should progress toward the next cycle carry over? | Phase 4 go-live | **Awaiting company decision.** Current: progress restarts with the new policy; earned entitlement is kept; changes for confirmed employees start today or later (never backdated). HR can adjust with a reason. |
| P-20 | Upper Management's default authority over leave | Phase 4 | Current: UM decides requests **transferred to them** (`leave.review_transferred`) and views leave; the pre-V2 default `leave.approve` for UM was removed so decisions follow HR → UM transfer. CEO can grant it back. Confirm. |
| P-21 | Pro-rating leave allowance for employees who join mid-year | Phase 4 go-live | **Awaiting company decision.** Not pro-rated: the full allowance is allocated, and allocation preview shows it per employee so HR can adjust with a reason. |
| P-22 | Are rotation days counted as calendar days? | Phase 4 | **Awaiting company decision.** Current: yes (every day of a rotation request is charged). |
| P-24 | What counts as "approaching rotation eligibility" on dashboards? | Phase 5 | HR-configurable per existing rotation policy, integer 1–100% of eligible cycle remaining. Existing 25% default preserved. Audited, revision-protected setting; no entitlement impact. Company choice remains open. |
| P-23 | Default reminders: expiry 30/7/1 days before; employee reminder the day before approved absence; HR notice the day after it ends | Phase 4 | On, HR-configurable in Leave Settings → Reminders. |
| P-07 | Is Half Day used, and where? | Phase 3 | Implemented: per-site policy toggle, off by default; credit fixed at 0.5; rotation treatment is Phase 4 policy |
| P-08 | Attendance correction window | Phase 3 | Implemented: optional days per site/company; unset = no age lock, but every change to finalized attendance is an audited amendment with a reason |
| P-09 | Minimum staffing levels per department/site | Phase 5 | Implemented: optional per site/department, advisory warnings in Leave Review and the calendar; nothing seeded; never blocking. Provide figures to configure. |
| P-10 | Who is the IT Manager? | Phase 2 go-live | Implemented: HR requests → CEO approves in System Administration → IT Manager Authority; or the one-time `user:bootstrap-it-manager` operator script (refuses if one exists). |
| P-15 | How broad may the IT Manager's delegation be? | Phase 2 go-live | Implemented (V2-ADR-009): ordinary and administrative permissions yes; protected authority and confidential business data (pay, contracts, employee documents, business history, workforce exports, procurement prices, field audiences) no. So roles containing those (e.g. the HR system role) are assigned by the CEO, or by holders. Confirm. |
| P-11 | Backup retention period and destination ownership (company Dropbox / Google Drive / OneDrive account) | Phase 8 | Configurable; no live destination connected |
| P-12 | MFA method for privileged operations | Phase 2 | Implemented: authenticator-app TOTP (RFC 6238) + 10 single-use recovery codes; no SMS. Confirm. |
| P-16 | Mandatory MFA rollout for CEO/IT Manager (target policy) | Go-live | Built and tested: set `MFA_REQUIRED_ROLES=CEO,IT_MANAGER` (no lockout; enroll-then-continue). Not enabled. Needs: rollout date, helpdesk/recovery owner, confirmation that CEO/IT have stored recovery codes. |
| P-13 | Company-specific attendance statuses and their credit | Phase 3 | Implemented: HR adds statuses mapped to a fixed category with a 0–1 credit (informational until Phase 4) |
| P-17 | Who should take attendance (Admin Lead holders per site) and who is enrolled from when | Attendance go-live | Admin Lead template ready; enrollment is explicit per employee with an effective date and reason |
| P-18 | Should finalize notices and missing-sheet reminders be on? | Attendance go-live | Both off by default (per-site policy) |
| P-14 | Should in-flight records block turning a module off? | Phase 2 | Implemented default: DISABLED is refused while a module has in-progress work (gate passes pending/outside, demands in review, IPOs purchasing, DCs being received, receipts pending, leave awaiting decision); READ_ONLY/MAINTENANCE stay allowed. Confirm or adjust. |

## B. External prerequisites (not available to the developer)

| ID | Prerequisite | Blocks |
|---|---|---|
| X-01 | Push identity: owner authorized the local `ryvostudios` account (2026-12-09). | Resolved; used for the 2026-12-12 feature-branch push |
| X-02 | Repository is **public**. Recommendation and collaborator/integration checklist in EXTERNAL_VERIFICATION.md. | Owner action |
| X-03 | Company Dropbox / Google Drive / Microsoft OneDrive OAuth apps and company accounts (Phase 8 destinations are built and mock-tested; setup in BACKUP.md §11) | Live backup verification |
| X-04 | Approve and create the external scheduler (recommended: Render cron job, $1/month minimum, running `scheduler:tick && backup:worker` every 15 minutes; BACKUP.md §12). Built and tested locally; nothing created. | Reliable automatic backups |
| X-08 | Name at least two recovery-key custodians and where each private key is kept offline (BACKUP.md §5.3); generate production keys with `npm run backup:keygen` | Production backups that someone can actually restore |
| X-05 | A verified channel (email) for security notices and recovery links. Today: in-app notices to the owner and all CEO/IT accounts; the initiator hands the recovery link over manually. | Fully self-service recovery and out-of-band notice |
| X-06 | Meta WhatsApp Cloud API credentials and templates | Real WhatsApp delivery (deferred, unchanged) |
| X-07 | **Resolved for the verified configuration (2026-12-12).** Verified 2026-12-12 in the Render dashboard (read-only): `esdms-app-staging` is the only Render service connected to `ryvostudios/ESDMS`; it deploys branch `main`, with Auto-Deploy **off** and Pull Request Previews **off**. No Blueprint is linked to this repository, so no ESDMS preview environments exist. The two `permit-*` services and the only Blueprint belong to a separate repository. No ESDMS API service exists in Render yet. The feature branch `feature/esdms-v2-platform` was then pushed (no deployment was triggered). Re-check these settings before creating the ESDMS API service, enabling auto-deploy or opening a PR with previews. | Push done; PR, merge and deployment still need separate authorization |

## C. Engineering follow-ups (not company policy)

| ID | Item | Status |
|---|---|---|
| T-01 | Inspect dashboard query plans with a realistic employee count (hundreds to thousands) and add indexes only where justified | Partly done (Phase 6): 2,000 employees / 300k notifications measured, feed plans use indexes, no new index justified. HR Action Center ~0.3 s (setup classification). Independent Phase 9 100/500/2,000 measurements and memory/concurrency diagnostics are in PHASE9_PERFORMANCE.md. Open: production-equivalent sizing |
| T-03 | Generate VAPID keys for each environment (`npx web-push generate-vapid-keys`), store them as secrets, and verify push on real devices | Partly done (Phase 8): dev-only keys in `~/.esdms-pg/dev/web-push-dev.env` (outside the repository); protocol-level delivery verified against a local stand-in. Open: production keys, a real browser opt-in (Chrome's permission prompt needs a person) and real devices |
| T-05 | Open representative exports in Microsoft Excel (Windows and Mac) to confirm layout, print setup and conditional fills; automated checks used ExcelJS only | Open. Phase 8 prepared six synthetic archive workbooks for manual review in `~/ESDMS-review/T-05-phase8-management-archive/` (README inside); not visually inspected |
| T-06 | Define and approve the Phase 8 management-archive service actor (which reports, which scope) | Implemented and tested with synthetic data (BACKUP.md §9–§10); the production scope and report list are a company decision, not yet made |
| T-04 | Set `JOB_RUNNER_TOKEN` (≥ 32 random characters) when the Phase 8 scheduler is configured | Open (signed tick and run endpoints answer 404 until then) |
| T-02 | Test on real iPhone, Android and Safari devices | Open |
