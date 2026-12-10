# Notifications, Action Center and reminders (V2 Phase 6)

Decisions are recorded as V2-ADR-013. This document is the interface
contract for modules.

## 1. What existed (Phase 6A audit), and is kept

| Piece | Behaviour | Kept as |
|---|---|---|
| `notification_outbox` | One durable table for IN_APP (written SENT immediately), WHATSAPP and SYSTEM jobs. Unique `idempotency_key` (duplicates ignored), `FOR UPDATE SKIP LOCKED` claiming, leases, max 5 attempts, UNCERTAIN for external deliveries that may have happened (never auto-resent), VOID, DISABLED, SIMULATED | **The only delivery store.** It gains a PUSH channel. No second outbox. |
| `outbox.processor.js` | 30 s in-process drain of SYSTEM then WHATSAPP. Module-paused entity types wait in the queue. Per-entity recheck handlers | Drains PUSH too. |
| `recipient-resolver.js` | Active users with an effective capability (DENY applied) in site (and optionally department) scope, CEO or all-scope holders | Unchanged; all capability-based routing uses it. |
| `shared/notifications/notify.js` | IN_APP to users or to a capability, idempotent keys | **The single producer entry point.** Now applies the event registry, preferences and push fan-out. |
| `whatsapp-provider.js` | Official provider when configured, otherwise DISABLED rows; simulated mode recorded as SIMULATED | Unchanged; shown as Simulated or Not configured, never as working. |
| `GET /notifications` | Last 50 rows for the user, or for the user's role at the user's site | Replaced by a paginated, filterable feed with read state. The old shape stays for the bell. |
| Producers | Gate Pass (approved/completed, PDFs); demand, pricing, IPO, DC, receiving events; leave, rotation and attendance events; security notices | Kept and registered; gaps filled (see §4). |
| Reminders | Attendance missing sheets, leave/rotation expiry, upcoming absence and return: idempotent by outbox key; run by in-process timers | Consolidated in a **job registry** with persisted run state, a bounded runner, an authenticated trigger for the Phase 8 scheduler, and a CLI. Timers remain only as a convenience. |

## 2. Event registry (`shared/notifications/registry.js`)

Each module exports `events` from `<module>.notifications.js`. These are
trusted code, not templates.

```js
{ type: "LEAVE_REQUEST_SUBMITTED", module: "leave", category: "LEAVE",
  title: "New leave request to review",          // safe, generic
  describe: (payload) => "Annual leave, 21 Dec – 24 Dec",  // dates/categories only
  link: (row) => "/workforce/leave-review",       // in-app paths only
  priority: "NORMAL" | "HIGH", mandatory: false, channels: ["IN_APP", "PUSH"],
  retention: "STANDARD" | "SECURITY" }
```

- **Unregistered event types** still display, with a generic title, so
  history stays readable.
- **Links** are relative in-app paths only, never external URLs. The linked
  page enforces current authorization.
- **Categories:** Workforce, Attendance, Leave, Rotation, Gate Pass,
  Procurement, Receiving, Administration, Security, Announcements, System.
  Backup, Help Desk and Company Mail are reserved for later phases and have
  no events yet.

## 3. Delivery and read state

- **Visibility.** `GET /notifications` shows a user only rows addressed to
  them, or to their *current* role at their *current* site. Filters:
  unread, category, date, search over registry titles. Paged.
- **Read state** is per user in `notification_reads`, so role-addressed rows
  work. Marking read never changes any business record.
- **Module availability.** Rows of a module that is now unavailable stay in
  history and are marked "module unavailable", with no link.
- **Preferences** (`notification_preferences`, company defaults in
  `notification_defaults`):
  - Keys are `category:<CATEGORY>` or `event:<TYPE>`, per channel
    (IN_APP, PUSH).
  - They're applied when a notice is created. Mandatory events ignore
    opt-outs.
  - Preferences can only remove deliveries, never add recipients.
- **Push.** Users with a live subscription and push enabled get one PUSH
  row per notice (`<key>:push`).
  - **Content:** the registry title only (generic) plus the link.
  - **Delivery:** via `web-push` when VAPID keys are configured; otherwise
    recorded DISABLED (not configured).
  - **Stale or invalid:** older than 24 h at send time → VOID; a 404/410
    response revokes the subscription.

## 4. Action Center (`shared/actions/`)

Each module exports `providers` from `<module>.actions.js`:

```js
{ id: "leave.review-queue", module: "leave", category: "Leave review",
  label: "Leave and rotation requests awaiting HR",
  permissions: ["leave.review", ...], requiresEmployee: false,
  list: async (actor, { limit }) => [{ id, title, summary, status, createdAt, dueDate?, priority?, assignedToMe, to }] }
```

- **Built on the module's own services.** Providers call the module's
  existing list services and queues, so scope, DENY and state come from the
  authoritative module.
- **No completion state of its own.** An item disappears when the module's
  state changes. Approving happens on the module's own screen.
- **`GET /api/v1/actions`** aggregates the providers the user may run for
  modules available to them, with failures isolated per provider. It
  supports filters, search, sort and paging. `GET /actions/summary` returns
  counts. The Phase 5 "Needs your attention" panel uses the same summary,
  so the two can't disagree.
- **No invented urgency.** Due dates appear only where the record has one
  (for example a gate pass's expected return date).

## 5. Jobs (`shared/jobs/`)

- **Registry and locking.** Modules register jobs:
  `{ id, module, run: async ({ today }) => result }`. A run takes a
  PostgreSQL advisory lock per job, records `job_runs(job, run_key)`, and is
  idempotent (outbox keys).
- **Entry points:**
  - `npm run jobs:run [-- <job>]` (CLI);
  - `POST /api/v1/system/jobs/run`, authenticated by `JOB_RUNNER_TOKEN` and
    bounded to a fixed list of jobs.

  Both are for the Phase 8 external scheduler. In-process timers stay as a
  best-effort fallback.
- **Correctness at run time.** Each job reads current state when it runs,
  so a cancelled request is never reminded. Recipients are resolved when
  sending.
- **Not yet operational.** Nothing is scheduled in production until Phase 8
  configures and verifies a scheduler.

## 6. Announcements

- **Data:** `announcements` (plain text, never HTML): category COMPANY or
  TECHNICAL; audience by site, department and roles; priority; DRAFT →
  PUBLISHED → ARCHIVED; publish and expiry dates.
- **Who publishes:** COMPANY needs `announcements.company.publish` (CEO, HR,
  UM), limited to the publisher's site unless they have company-wide scope.
  TECHNICAL needs `announcements.technical.publish` (CEO, IT Manager).
- **On publishing:** in-app notification to the current audience
  (idempotent), and the announcement appears in a dashboard widget.
- **Unchanged:** the maintenance notice and the CMS content settings stay
  independent.

## 7. Future email (Phase 10 boundary)

- **Channels are providers** behind the outbox. A future `EMAIL` channel
  would be a company system sender configured by IT. It would never use an
  individual employee's Outlook mailbox.
- **Company Mail is separate.** Turning it, or any external provider, off
  never affects in-app delivery.
