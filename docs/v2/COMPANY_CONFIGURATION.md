# Company configuration and policy approval

This guide records supported configuration and decisions to obtain. Example
figures and installed defaults are not official company policy. Use synthetic
preview before an authorized live change. No production policy was activated
by this audit. Keep the approved policy document, approver and cutover date
alongside the change record.

| Decision | Graphical surface / supported behavior | Company must confirm |
|---|---|---|
| Rotation formula P-01 | Rotation → Policies → New policy/version: required eligible days, earned rotation days and effective date; simulator available. | Actual formula and start date. No policy or accrual is automatically assigned. |
| Categories P-02/P-07/P-13 | Rotation version credits per finalized category; Attendance Settings controls half-day availability and additional category-mapped statuses. | Which facts earn full/half/no credit. Scheduled absence is separate from observed attendance. |
| Accrual method P-03 | Completed cycles only; proportional method refused. | Proportional rounding/expiry/accounting specification before a future supported method. No unapproved proportional calculation was added. |
| Carry-forward P-04/P-05 | Earned rotation lots accumulate until their individual expiry; leave category versions configure carry-forward and expiry. | Which categories carry forward and legal/company exceptions. |
| Expiry P-04 | Rotation/category month settings, blank means no expiry. Installed requested default 12 months. Leap-day month addition clamps the day; expiry date itself is unavailable. | Official anniversary convention and exceptions. |
| Opening balances P-06 | Rotation Employees / Leave Balances, or Opening Balances Excel preview/import: actual days, earned/expiry dates, source and mandatory reason. | Reconciled source balances, cutover and authority. Do not fabricate historical attendance. |
| Mid-year allocation P-21 | Leave allocation preview/apply currently allocates full configured allowance. Audited adjustments are available. | Prorating basis, rounding and exceptions before automated prorating can be designed. Full allocation is not an approved policy merely because supported. |
| Policy change progress P-19 | New policy assignment starts a new progress segment; earned lots retain original dates/rules. Confirmed employees cannot be backdated. | Whether future progress should carry across policy changes. A configurable transfer rule awaits business semantics. |
| Rotation day counting P-22 | Rotation requests currently count calendar days. Leave categories separately support calendar/working-day counting and weekly-off/holiday exclusions. | Whether rotation should follow a different approved calendar. No working-day rotation policy is invented. |
| Leave categories P-05 | Leave Settings → Categories: versioned allowance, calendar/anniversary basis, metered/unmetered, eligible employment types, paid state, reason/document, half-day, calendar exclusions and expiry. | Category definitions/allowances and mandatory evidence. Existing categories without rules retain unmetered behavior until reviewed. |
| Leave allocation P-05/P-06 | Allocation preview identifies existing allocations, missing rules and own-account exclusions; apply is idempotent. | Allocation population, year basis and approval. |
| Approval authority P-20 | Roles/individual permissions and HR → named eligible UM transfer. No self-decision. UM default decides transferred requests. | Authorized reviewers and any broader approval delegation. Position names grant no authority. |
| Correction window P-08 | Attendance Settings → company/site policy: optional age limit, half day, finalize notices and missing-sheet reminders. Finalized changes always require audited correction/amendment. | Window and notice policy; unset is not an implicit approval to ignore history controls. |
| Attendance population P-17 | Effective-dated employee enrollment; assigned Admin Lead template per site. | Who records attendance and which employees/dates participate. |
| Staffing minimums P-09 | Workforce Calendar staffing settings per site/department. Advisory only. | Numbers and ownership. Warnings do not become unapproved blocking rules. |
| Approaching eligibility P-24 | Rotation → Policies: eligible cycle remaining percentage 1–100, default 25, revision/history. Dashboard and balance report share the snapshot classification. | Official per-policy percentage. It changes no entitlement. |
| Reminder thresholds P-23/P-18 | Leave Settings → Reminders and Attendance company/site policy. | Expiry/absence thresholds, enabled channels and escalation. Production scheduler completion must be observed separately. |
| Backup retention P-11 | System Administration → Backup & Recovery: retention preview/apply, destinations and schedules. | Retention/RPO/RTO, destination owner and independent copies. Full recovery points require complete objects and verified copies. |
| Privileged MFA P-12/P-16 | Security → enrollment with recent password verification, authenticator confirmation and one-time recovery codes. Operator sets approved enforcement through `MFA_REQUIRED_ROLES`. | Rollout date, CEO/IT enrollment, recovery owner and verified owner-notification channel. Do not activate enforcement before these gates. |
| IT authority P-10/P-15 | HR requests; CEO approves protected IT assignment. Ordinary/admin delegation stays below confidentiality ceilings. | Actual IT Manager and approved delegation breadth. |
| Module availability P-14 | System Administration → Modules: impact plan, explicit changes and reason, step-up. Unsafe disable with pending work refused. | Maintenance ownership and coordinated procurement transitions. Never delete data to disable a component. |

Unknown business rules above are genuine company decisions, rather than missing
configuration for already-supported behavior. P-24 was a locally actionable
fixed display threshold and is now configurable. Proportional accrual, progress
transfer, automated prorating and alternate rotation calendars need approved
calculation semantics before extending the supported engine. They are not
silently simulated or presented as implemented options.

Before go-live, HR should export/review policy assignments and opening balances,
confirm an empty exception queue or document each legitimate exception, run
synthetic representative requests and verify balances, expiry, cancellation,
correction and reviewer transfer under the chosen configuration. Keep accrual
inactive for anyone without an approved policy and confirmed opening balance.
