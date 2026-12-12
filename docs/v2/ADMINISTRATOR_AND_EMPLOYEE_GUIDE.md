# Operating guide

Navigation follows effective permissions, module availability and company menu
configuration. Missing navigation is not authorization. Read-only modules permit
viewing but refuse changes; maintenance/disabled notices should be escalated to
IT. Disabling never deletes records. Reports and notifications recheck current
access when opened.

## Employees

Sign in using your company-issued account and change an initial temporary
password when prompted. Open Security to enroll an authenticator if required or
approved. Reconfirm your password before setup, scan only your own QR, enter the
current code and keep the one-time recovery codes independently protected.
Never share your login, enrollment secret or recovery link.

My Workforce contains the linked employee's own profile, documents, attendance,
rotation and leave information, subject to each effective capability. Attendance
shows recorded facts separately from scheduled absence. Submit a correction with
clear supporting details; supported evidence is decoded JPEG/PNG up to 5 MiB,
maximum three retained entries. Use authorized preview/download; removing evidence
from a pending own request keeps its private audit history. PDF evidence uploads
are not supported by this correction feature. Leave attachment support is separate.

Before submitting leave or rotation, review available/reserved/expired days and
the calculated dates. Read clarification requests, reply in the same conversation
and attach permitted evidence. Internal management notes are not employee messages.
Withdraw eligible pending requests or use the supported cancellation/amendment
workflow; do not submit duplicate requests to correct an approved one.

Use notifications and Action Center links to open the current record. Enable push
only on a device you control. Sign out on shared devices and confirm success.
A failed sign-out must be retried; it does not mean the server session ended.
Installation/help instructions are in Help. Updates prompt rather than silently
reloading an active form; save work before accepting an update.

## HR and authorized reviewers

Configure approved business rules through Rotation Policies, Leave Settings,
Attendance Settings and Workforce Calendar. Use COMPANY_CONFIGURATION for decisions
and cutover. Do not activate accrual without an approved assigned policy and a
confirmed opening balance, including explicit zero where appropriate. Preview
imports, resolve validation/duplicate warnings and confirm the exact workbook.
No historical attendance or opening amount is inferred automatically.

Maintain employee employment/site/department assignments through their workflow.
Job titles and departments grant no application authority. Create ordinary employee
logins through employee management. Request protected IT authority for CEO approval;
ordinary HR authority cannot self-promote.

On an attendance sheet, check site/date/roster, explicitly mark statuses and save
a draft before finalization. Bulk present is an explicit action. Resolve unmarked
rows and discrepancies; finalized history changes through audited corrections.
A stale edit must reload current revision rather than overwrite another recorder.

For leave, verify balance, evidence and advisory staffing warnings. Approve/reject,
request information or transfer to a named eligible UM within scope. Optional
employee-visible decision reasons differ from protected internal notes. Never
decide your own request. Reconcile entitlement flags using reasoned adjustments;
never delete earned history to make a balance appear correct.

For P-24, Rotation → Policies shows eligible cycle remaining percentage. Default
25% means remaining eligible days are at most one quarter of the required cycle,
using last accrual progress. A change affects display classification, not earnings.
Review threshold history if another edit makes your revision stale.

Use scoped reports and retain exported files only in approved company locations.
Price/compensation visibility requires separate permission; an export capability
does not widen it. Follow the company's retention and handling rules.

## IT administrators

System Administration integrates organization, users/roles, modules, branding,
content/navigation, Help, notification wording, integrations, audit and backup.
Technical administration does not authorize employee confidential data or prices.
Permission DENY and protected CEO/IT/recovery rules remain authoritative.

Preview palette changes and satisfy contrast validation. Preview navigation with
current permissions, retain protected destinations and save an audited revision.
Manage plain structured content rather than CSS/HTML/scripts. Help supports drafts,
publish/archive and audience/module filtering. Avoid publishing confidential
business facts into help or public support fields.

Notification templates show registered events, approved variables and synthetic
preview. Mandatory security meaning and generic push payloads remain fixed. Version
changes do not expose arbitrary event data or bypass recipient authorization.

PDF templates apply to new issuance, with existing on-demand Demand List generation
using current settings. Preview before saving. Canonical identifiers, required
fields, signatures and verification are controlled by code. Historical stored
issued PDFs keep their original bytes; do not replace them to restyle old records.

Use Module Management's impact plan and reasoned explicit changes. Coordinate real
purchasing dependencies; do not silently cascade or delete data to turn something
off. Use maintenance/read-only as appropriate while preserving pending operations.

Backup metadata is visible only through the relevant capabilities. A full verified
recovery point requires complete database/files and a verified destination. A copied
incomplete package is still incomplete. Database-only and management archive packages
are labelled separately. Preview retention, preserve earlier verified points and
record genuine isolated restore evidence. The new activity workbook contains only
administrative metadata. Decryption keys belong to custodians, not the UI.

Production provider connections, schedules, key generation, mandatory MFA, repository
privacy and releases require the specific company approvals in RELEASE_PLAN and
EXTERNAL_VERIFICATION. This guide does not authorize them.

## Privileged MFA production rollout — prepared, not activated

1. Approve the rollout owner/date, verified account-owner notification channel,
   protected lost-device recovery owner and emergency support coverage. Confirm
   exact CEO and IT Manager identities through the protected authority registry.
   Manual recovery-link handover does not satisfy verified notification.
2. Before enforcement, have each account owner open Security, complete password
   step-up, enroll a standard RFC 6238 authenticator and confirm a current code.
   Store the ten one-use recovery codes independently from that authenticator.
   Never give a setup QR or recovery code to an ordinary administrator.
3. Confirm System Overview's privileged MFA coverage against the expected account
   list. Test a fresh authenticator sign-in and privileged step-up. Rehearse
   replay/rate-limit and protected lost-device recovery using synthetic local
   identities; do not intentionally lock out a real privileged company account.
4. After explicit production approval, the authorized deployment operator sets
   `MFA_REQUIRED_ROLES=CEO,IT_MANAGER` in the approved backend environment. Verify
   readiness and the enrollment-required path without disabling backend guards.
   This configuration change was not made by the audit.
5. Have each privileged owner use **Log out**, confirm it succeeded and sign in
   again with password plus MFA. Logout increments that user's session version,
   invalidating their earlier cookies; test a retained test session is refused.
   Merely setting the policy or enrolling a factor does not universally revoke
   existing sessions. Do not leave pre-rollout sessions silently trusted.
6. Confirm both privileged owners can still reach Security/recovery administration
   and that ordinary users cannot acquire protected recovery authority. Record
   results without codes/tokens. Monitor failed MFA and owner recovery notices.
7. For a lost authenticator, the owner uses a one-time recovery code if available;
   otherwise follow the protected recovery workflow with current-role checks,
   authorized step-up/MFA, reason and verified owner delivery. Reset/recovery
   revokes sessions and requires appropriate re-enrollment/password change.
   If legitimate access fails, stop the rollout and follow the approved incident
   procedure; never bypass MFA, expose secrets or weaken delegation to regain it.
