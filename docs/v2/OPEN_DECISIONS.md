# Open company decisions and external prerequisites

Nothing here is invented policy. Where code needs a value before the company
decides, it ships as **configuration with no official default**, and the item
stays open here until the owner answers.

## A. Company policy decisions

| ID | Question | Needed by | Current handling |
|---|---|---|---|
| P-01 | Official rotation formula: eligible working days per cycle and rotation days earned (spec example 26 → 4 is illustrative only) | Phase 4 | HR-configurable policy; no policy pre-seeded; no accrual until a policy and opening balance are assigned |
| P-02 | Do leave, absence, off-duty days, public holidays and half days count toward rotation eligibility? | Phase 4 | Per-policy configuration flags |
| P-03 | Completed-cycle only, or proportional accrual? | Phase 4 | Completed-cycle only unless approved |
| P-04 | Does entitlement expire one year after the earned date or on the calendar anniversary (and what about 29 Feb)? | Phase 4 | Default: earned date + 1 calendar year, with 29 Feb → 28 Feb; configurable |
| P-05 | Which leave categories must NOT expire (statutory or contractual)? | Phase 4 | Expiry is configured per category; default "1 year" applies only where HR enables it |
| P-06 | Opening rotation/leave balances for existing employees (source and cut-over date) | Phase 4 go-live | Graphical opening-balance entry with a mandatory reason; nothing fabricated |
| P-07 | Is Half Day used, and where? | Phase 3 | Implemented: per-site policy toggle, off by default; credit fixed at 0.5; rotation treatment is Phase 4 policy |
| P-08 | Attendance correction window | Phase 3 | Implemented: optional days per site/company; unset = no age lock, but every change to finalized attendance is an audited amendment with a reason |
| P-09 | Minimum staffing levels per department/site | Phase 5 | Optional configuration; warnings only, never blocking |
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
| X-01 | Push identity: owner authorized the local `ryvostudios` account (2026-12-09). | Resolved, but pushing is still held by X-07 |
| X-02 | Repository is **public**. Recommendation in CURRENT_STATUS.md → "Making the repository private". | Owner action |
| X-03 | Company Dropbox / Google Drive / Microsoft OneDrive OAuth apps and company accounts | Live backup verification |
| X-04 | Hosting scheduler for weekly backups (Render cron job or external scheduler; Render free web services sleep) | Reliable automatic backups |
| X-05 | A verified channel (email) for security notices and recovery links. Today: in-app notices to the owner and all CEO/IT accounts; the initiator hands the recovery link over manually. | Fully self-service recovery and out-of-band notice |
| X-06 | Meta WhatsApp Cloud API credentials and templates | Real WhatsApp delivery (deferred, unchanged) |
| X-07 | **Blocking push.** Render settings could not be verified: no Render CLI/API credentials on this machine, and dashboard.render.com shows an error page in the automated browser. Needed: confirm (or give read access to confirm) that the ESDMS Render services auto-deploy only from `main`, that PR previews are off for each service, and that the Blueprint has no preview environments. `render.yaml` declares no `previews:` key. | Pushing the feature branch and opening the draft PR |
