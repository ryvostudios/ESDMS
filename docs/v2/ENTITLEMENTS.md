# Rotation and leave entitlements (V2 Phase 4)

Phase 4A design. Read this before changing Rotation, Leave or their
requests. Decisions are recorded as V2-ADR-011.

## 1. What existed (kept, extended — never replaced)

| Existing | Kept as |
|---|---|
| `rotation_policies` (name, work_days, off_days, active) | The policy **identity** and its work/off pattern. Entitlement rules are added as **versions** (`rotation_policy_versions`). |
| `employment_assignments.rotation_policy_id` | Still the employee's work pattern. **Entitlement accrual** needs an explicit enrollment (`rotation_enrollments`) with a confirmed opening balance, so nobody accrues by accident. |
| `employee_rotation_ledger` (CREDIT/DEBIT/ADJUSTMENT, delete-protected) | **Legacy ledger, preserved and readable.** Its balance is shown as "legacy, needs reconciliation" until HR records an opening balance; nothing is migrated or given an expiry automatically. |
| `leave_types` (requires_document, tracks_balance) | The leave **category identity**. Rules are added as versions (`leave_type_versions`). |
| `leave_requests` (SUBMITTED/APPROVED/REJECTED/CANCELLED) and the existing endpoints, self-only/no-self-decision rules and transactional history | The **one** request workflow for leave **and rotation** requests, extended with new states, review stage, reviewer assignment, conversation and attachments. |

## 2. Module ownership and dependencies

- **Rotation** owns rotation policies, versions, enrollments, rotation
  entitlement accrual, adjustments and reports.
  - It depends on nothing hard.
  - It consumes Attendance only through `attendance.read-model.js`.
  - If Attendance is unavailable, accrual pauses, the event cursor doesn't
    advance (nothing is lost), and earned entitlement is untouched.
- **Leave** owns leave types, versions, allocations, and the leave **and
  rotation** request workflow (review, transfer, conversation,
  attachments).
  - It reserves rotation entitlement only through Rotation's interface
    (`rotation.entitlements.js`).
  - With Rotation unavailable, rotation requests can't be submitted or
    approved; leave requests are unaffected.
  - With Leave disabled, rotation accrual and balances keep working;
    absence requests pause.
- **Shared accounting** (`shared/entitlements/`) is infrastructure, like
  audit: one ledger engine and two tables, used by both modules. Each lot is
  tagged with its owning module.

## 3. Units

All entitlement arithmetic uses **integer centi-days** (1 day = 100 units;
half day = 50). Policies store required and earned amounts in centi-days.
There is no floating point in accounting. The legacy `numeric(6,2)` ledger is
converted exactly (× 100) only for display.

## 4. Accounting model

**`entitlement_lots`** are immutable grants.
- Fields: employee, module (ROTATION/LEAVE), leave type (LEAVE),
  `amount_units`, `earned_on`, `expires_on` (NULL = never), `source_type`
  (ACCRUAL, ALLOCATION, OPENING_BALANCE, ADJUSTMENT), `source_key`
  (idempotency, e.g. `cycle:<enrollment>:<n>`), policy version, reason,
  actor, created_at.
- A lot is never edited or deleted. A reversal is recorded on the lot
  (`reversed_at`, reason) only when it is **completely unused**; otherwise
  the lot is flagged `needs_reconciliation`.

**`entitlement_allocations`** are where entitlement goes.
- Fields: lot, `amount_units`, `absence_date` (NULL for administrative
  deductions), request (or adjustment), `state` RESERVED or RELEASED, actor,
  timestamps.
- One row per lot per absence day, so partial cancellation and expiry
  boundaries are exact.

**Derived at read time (no scheduler needed for correctness):**

| Figure | Rule |
|---|---|
| Lot remaining | `amount − Σ allocations(RESERVED)`, or 0 if reversed |
| Used | RESERVED allocations with `absence_date < today`, plus administrative deductions |
| Reserved | RESERVED allocations with `absence_date ≥ today` |
| Expired | remaining on lots with `expires_on ≤ today` |
| Available on day *d* | Σ remaining of lots with `earned_on ≤ d < expires_on` (or no expiry) |
| Pending demand | duration of SUBMITTED/INFO_REQUESTED requests (shown, never deducted) |

**Expiry.**
- `expires_on = earned_on + expiry_months` (PostgreSQL month arithmetic). The
  default is 12 months, from the requested one-calendar-year default.
- The lot is usable for absence days strictly before `expires_on`.
- Leap day: earned 2028-02-29 with 12 months gives `expires_on` 2029-02-28,
  so the last usable day is 2029-02-27. This is deterministic and tested.
- Earning more never extends an existing lot's expiry: every lot keeps its
  own date.

**Consumption order.** For each absence day, take lots valid that day,
**soonest `expires_on` first** (no expiry last), then oldest `earned_on`,
then id.

**Negative balances.** These are never created by requests (approval fails
if any day can't be fully covered). An administrative deduction larger than
what's available is refused. A reversal that can't be undone because the
days were already used flags the lot `needs_reconciliation` for HR instead
of going negative.

## 5. Rotation policies and accrual

**`rotation_policy_versions`** belong to a policy.
- `effective_from`.
- `method`: COMPLETED_CYCLE. PROPORTIONAL is rejected as "not supported
  yet"; it's only accurate with a confirmed rounding rule (P-03).
- `required_units` (e.g. 2600 = 26 days) and `earned_units` (e.g. 400).
- `category_credits`: centi-days credited per finalized day of each
  attendance category, from 0 to 100. Defaults: PRESENT 100, HALF_DAY 50,
  everything else 0. This is how HR sets the treatment of half days,
  approved leave, public holidays, off duty, absence and rotation days.
  Attendance's own informational status credit isn't used.
- `carry_forward`, `expiry_months` (NULL = never; default 12),
  `max_balance_units` (NULL = no cap).
- New versions only; old versions are never edited. **No policy is
  seeded.**

**`rotation_enrollments`.**
- Fields: employee, policy, `accrual_from`, `opening_confirmed_at/by`
  (required, even when the opening balance is zero), `ended_on`.
- **Accrual runs only for confirmed enrollments.**

**Accrual (deterministic recomputation, idempotent).**
- For an enrollment, read finalized attendance facts from `accrual_from` to
  yesterday via `finalizedAttendance()`.
- Sum per day: the `category_credits` value for the day's category, from
  the version in force that day.
- Cycle *n* completes on the first day the running total reaches
  *n* × `required_units`, using the version in force on that day for the
  threshold and the earned amount.
- Expected set = one lot per completed cycle, `source_key =
  cycle:<enrollment>:<n>`.
- Compared with existing accrual lots:
  - **Missing:** create it (unique `source_key` makes duplicates
    impossible). It's skipped with a flag if the cap is reached.
  - **Unchanged:** kept. Its earned date is never moved, so expiry never
    shifts.
  - **No longer completed** (an attendance correction lowered the total):
    reversed if unused, otherwise flagged `needs_reconciliation` for HR.
    It's never silently erased.
- **Events:** `eventsAfter()` drives which employees to recompute.
  - Duplicate or out-of-order events don't matter, because recomputation
    reads current facts.
  - The cursor lives in `module_event_cursors` and is re-read with a
    10-minute overlap.
  - Recomputation is serialized per employee by an advisory lock.

## 6. Leave policies

**`leave_type_versions`** belong to a leave type.
- `effective_from`; `metered` (unmetered types such as unpaid leave don't use
  entitlement).
- `annual_allowance_units`; `allocation_basis` CALENDAR_YEAR or
  ANNIVERSARY; `day_counting` CALENDAR or WORKING.
- `weekly_off_days` (ISO weekday numbers, WORKING only);
  `exclude_public_holidays`; `half_day_allowed`; `paid`.
- `requires_document`, `requires_reason`; applicable employment types (NULL
  = all).
- `carry_forward`, `expiry_months` (NULL = no expiry; default 12 where HR
  enables it).
- **No allowance is seeded.**

**Allocation.** HR runs **Allocate entitlement** for a type, period and set
of employees.
- Preview first, then apply.
- Idempotent per employee, type and period (`source_key`).
- There's no automatic yearly job, because there's no confirmed scheduler
  (X-04).

**Duration.** Counted from start to end (half day = 50 units); WORKING
counting skips configured weekly off days and, optionally, public holidays
(via Attendance's holiday list, when Attendance is available).

## 7. Request lifecycle (one state machine, leave and rotation)

`kind` is LEAVE or ROTATION. `review_stage` is HR or UM.

```
SUBMITTED ──request info──▶ INFO_REQUESTED ──employee responds──▶ SUBMITTED
SUBMITTED ──transfer (HR)──▶ SUBMITTED [stage UM, assigned reviewer]
SUBMITTED [UM] ──return──▶ SUBMITTED [stage HR]
SUBMITTED ──approve──▶ APPROVED      (reserves entitlement, transactional)
SUBMITTED ──reject───▶ REJECTED
SUBMITTED/INFO_REQUESTED ──employee withdraws──▶ CANCELLED (existing state)
APPROVED ──employee asks to cancel──▶ CANCELLATION_REQUESTED
CANCELLATION_REQUESTED ──approve──▶ CANCELLED (future days released; past days stay used)
CANCELLATION_REQUESTED ──reject──▶ APPROVED
```

- **Amendment:** a new request with `amends_request_id`. Approving it
  atomically cancels the original (releasing its future days) and reserves
  the new days.
- **Transitions are dedicated endpoints.** There's no generic status PATCH.
- **Concurrency:** every transition locks the request row and checks the
  expected state and revision, so only one decision can win.
- **Approval** also locks the employee's entitlement (an advisory lock per
  employee and module). It re-validates coverage day by day and rejects
  overlap with another APPROVED or CANCELLATION_REQUESTED request.
- **Nobody acts on their own request.**
- **UM transfer targets** must be active, hold `leave.review_transferred`,
  be at the employee's site (or company-wide), and not be the employee.
- **Only the assigned reviewer** (or HR when the stage is HR) may decide.

## 8. Conversation and attachments

**`leave_request_messages`.**
- Fields: request, author, kind (MESSAGE, CLARIFICATION, RESPONSE, EVENT),
  `visibility` (EMPLOYEE or INTERNAL), plain-text body, created_at.
- Status changes are written as EVENT messages, which gives the timeline.
- Employees never receive INTERNAL rows. This is filtered in SQL, not in the
  client.
- Bodies are plain text and the client renders them as text, never HTML.

**`leave_request_attachments`.**
- Stored in the existing private storage service.
- PDF/JPEG/PNG only, checked by magic bytes; at most 5 MB.
- They carry the same visibility rule as messages and are downloadable only
  through an authorized endpoint.

## 9. Opening balances

- **Recording:** HR records opening balances per employee as
  OPENING_BALANCE lots, each with amount, earned date, expiry date
  (explicit or blank = none), source and reason.
- **Bulk import:** the same through an XLSX template, with a preview,
  row-level validation and duplicate detection, applied atomically.
- **Corrections:** through audited adjustments, never by editing history.
- **Legacy ledger:** stays as it is and shows as "needs reconciliation"
  until HR confirms the employee's opening balance.

## 10. Notifications, reminders and jobs

- **Channel and idempotency:** everything goes through the shared IN_APP
  outbox with idempotency keys.
- **Request events:** HR reviewers are notified when a request is
  submitted; the assigned UM when one is transferred; the employee when
  information is requested; the assigned reviewer when the employee
  responds; the employee on a decision; reviewers on a cancellation request.
- **Entitlement events:** new rotation entitlement earned, expiry reminders
  (configurable thresholds, default 30/7/1 days, recorded once per lot and
  threshold), upcoming absence (1 day before), expected return (HR reviewers,
  the day after the end), and adjustments.
- **Payloads** carry dates and categories only, never reasons or
  attachments.
- **Jobs:** the accrual and reminder jobs are in-process and idempotent.
  Durable external scheduling is Phase 8 (X-04).

## 11. Reports

These are registered in the manifests for Phase 7 and use the shared
workbook layout, `shared/reports/workbook.js`, extracted from Attendance.
Internal notes and attachments are never exported.

## 12. Implementation notes (as built)

- **Rotation carry-forward.** It's always on, as the requirement says.
  Accumulation is limited only by the policy's expiry and optional maximum
  balance.
- **Cap.** A cycle completed at the cap is stored as a zero-credit lot, so
  it can never be credited retroactively.
- **Progress** is counted per enrollment. A policy change starts a new
  enrollment; the confirmed opening balance carries over and earned lots
  are untouched (P-19).
- **Re-dating.** A correction that only moves a cycle's completion date
  doesn't re-date the existing lot; its expiry never moves.
- **Policy and rule versions** can't take effect before today. Backdated
  rules would reinterpret processed history.
- **Leave categories without rules** keep the pre-V2 behaviour: unmetered,
  with a requested-days check. A category with rules in force on the start
  date applies them.
- **Rotation requests** charge every calendar day (P-22). They need
  Rotation enabled and the employee's rotation setup ACTIVE (via
  `rotation.read-model.js`).
- **Pending overlaps.** Overlapping *pending* requests are allowed and shown
  to reviewers; overlap with approved absence is refused at approval.
- **Withdrawn vs cancelled.** A withdrawn pending request is stored as
  CANCELLED with no decision; the UI shows "Withdrawn". A cancelled
  approved request has `cancelled_at` and keeps its decision.
- **Opening balances** for rotation are confirmed once (zero allowed);
  corrections afterwards are audited adjustments. Leave opening lots can be
  added at any time; identical lots are refused as duplicates.
- **Jobs:**
  - rotation accrual and rotation expiry reminders every 5 minutes;
  - leave reminders hourly.

  Both are in-process and idempotent. A durable scheduler is Phase 8 (X-04).
- **Phase 5 follow-up fixes (lifecycle review):**
  - **Policy changes can't be backdated.** Once an employee's opening
    balance is confirmed, a rotation policy change starts today at the
    earliest. A backdated change would have ended the old enrollment early
    and reversed cycles already earned under it.
  - **A change replaces the original only if the original hasn't started.**
    This is checked again at approval time, so the original's past days
    can't be charged twice.
  - **No progress while accrual is paused.** Rotation progress isn't shown
    while accrual is paused, so the screen can't claim cycles that haven't
    been credited yet.
  - **Consumption policy.** Approved days count as *used* once their date
    passes, whatever attendance later shows. Attendance discrepancies never
    deduct automatically; HR uses an audited adjustment.

## P-24 approaching-eligibility display threshold

Rotation → Policies → Approaching eligibility lets `rotation.manage` holders
set a policy-wide whole percentage from 1–100 (default 25). An active employee
is close when `max(0, required − credited progress) × 100 <= required × percent`,
using the last accrual snapshot. Policy scope follows existing assignments
across sites. This advisory setting changes no earned or reserved entitlement.
Updates require the current settings revision and record actor/time and
before/after values in governance audit; the screen exposes the latest 100
changes. Rotation balance workbooks use the same read model and show the
threshold and classification. Dashboard text describes policy configuration.
Migration `1787456000000_rotation-approaching-threshold` adds two constrained
columns to the existing policy table. No new permission or configuration
subsystem is introduced. Official company selection remains P-24.
