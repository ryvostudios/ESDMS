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
| P-07 | Is Half Day a supported attendance status? | Phase 3 | Configurable status, off by default |
| P-08 | Attendance correction window and lock period | Phase 3 | Configurable; no default lock until confirmed |
| P-09 | Minimum staffing levels per department/site | Phase 5 | Optional configuration; warnings only, never blocking |
| P-10 | Who is the IT Manager, and who approves the one-time protected-role bootstrap? | Phase 2 go-live | Bootstrap through an explicit, audited operator step plus CEO approval in the UI |
| P-11 | Backup retention period and destination ownership (company Dropbox / Google Drive / OneDrive account) | Phase 8 | Configurable; no live destination connected |
| P-12 | MFA method for privileged operations (authenticator-app TOTP proposed) | Phase 2 | TOTP (RFC 6238), no SMS. Confirm before go-live. |
| P-13 | Which statuses besides the listed ones count as "other authorized attendance statuses"? | Phase 3 | Configurable status catalogue |
| P-14 | Should Procurement in-flight records block disabling Procurement/IPO/DC/Receiving, or force read-only? | Phase 2 | Default: such modules can only go to read-only while operations are outstanding |

## B. External prerequisites (not available to the developer)

| ID | Prerequisite | Blocks |
|---|---|---|
| X-01 | Push access to `ryvostudios/ESDMS` for the account doing development. `ashar-codes` is read-only; the locally signed-in `ryvostudios` account has admin. | Pushing branches and opening the PR |
| X-02 | Owner decision on repository visibility: it is **public**, and holds internal architecture, security design and runbooks (no secrets found). | — (report only) |
| X-03 | Company Dropbox / Google Drive / Microsoft OneDrive OAuth apps and company accounts | Live backup verification |
| X-04 | Hosting scheduler for weekly backups (Render cron job or external scheduler; Render free web services sleep) | Reliable automatic backups |
| X-05 | A verified channel for security notifications to account owners (email provider not configured; WhatsApp simulated) | Out-of-band notice of privileged password resets |
| X-06 | Meta WhatsApp Cloud API credentials and templates | Real WhatsApp delivery (deferred, unchanged) |
| X-07 | The Render dashboard: confirm no PR-preview or branch auto-deploy is enabled | Safe PR creation (commits carry `[skip render]` meanwhile) |
