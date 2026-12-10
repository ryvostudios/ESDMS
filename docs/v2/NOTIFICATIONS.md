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
| `GET /notifications` | Last 50 rows for the user, or for the user's role at the user's site, **including the raw payload** | Replaced by a paginated, filterable feed with read state. `data` stays an array; `meta` is added. The raw payload is no longer returned: only the registry title and whitelisted summary. |
| Producers | Gate Pass (approved to guards, completed, PDFs); demand, pricing, IPO, DC, receiving events; leave, rotation and attendance events; security notices | Kept and registered; gaps filled (see §8). |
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
  - **Opt-in only.** Push is off by default for every category; the browser
    permission prompt appears only after the user presses "Turn on push for
    this device" (`/settings/notifications`).
  - **Shared devices.** One browser endpoint belongs to one user: the last
    account to subscribe it owns it. Signing out removes this device's
    subscription on the server and in the browser before the session ends.
  - **Configuration.** `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` and
    `VAPID_SUBJECT` come from the environment only (generate with
    `npx web-push generate-vapid-keys`); only the public key is ever
    returned. The service worker imports `public/push-handler.js`, which
    opens same-origin paths only.
  - **Not verified on real devices or in production** (no keys are
    configured anywhere yet). Delivery logic is covered by tests with a fake
    push service.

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
- **READ_ONLY modules contribute nothing** (no action can be taken there);
  DISABLED and MAINTENANCE modules are listed as unavailable.

Registered providers:

| Provider | Built on | Who |
|---|---|---|
| `leave.review-queue` | Leave `queue()` (SUBMITTED at HR stage, cancellation requests) | Leave reviewers |
| `leave.transferred` | Leave `queue()` stage MINE | Transfer recipients |
| `leave.respond` | Own requests in INFO_REQUESTED | The employee |
| `attendance.corrections` | `listCorrections` (PENDING) | Correction reviewers |
| `attendance.sheets` | `submissionStatus` for the last 7 days at the user's site | Admin Leads (mark/finalize) |
| `rotation.reconciliation` | Rotation `balances` (setup RECONCILIATION) | `rotation.adjust` |
| `workforce_insights.setup` | `setupExceptions` (one item per kind of gap) | `workforce_insights.setup` |
| `gate_pass.approvals` | `listGatePasses` (PENDING_APPROVAL, not own) | Approvers |
| `gate_pass.overdue` | Vehicles outside past their expected return date | Gate keepers, site office |
| `material_demand.initial-review`, `material_demand.final-approval` | `listDemands` | Reviewers, approvers |
| `procurement.pricing` | `listPricingQueue` | Procurement |
| `ipo.purchasing` | `listIpos` (GENERATED/ACKNOWLEDGED/PURCHASING) | Purchasers |
| `receiving.deliveries`, `receiving.confirmations` | `listOpenDeliveries`, `listReceipts` | Receivers, departments |
| `users.it-authority` | IT authority `overview` (PENDING) | `it_authority.approve` |
| `notifications.failed-deliveries`, `notifications.failed-jobs` | Outbox and `job_runs` counts | `notifications.manage` |

## 5. Jobs (`shared/jobs/`)

- **Registry and locking.** Modules register jobs:
  `{ id, module, run: async ({ today }) => result }`. A run takes a
  PostgreSQL advisory lock per job, records `job_runs(job, run_key)`, and is
  idempotent (outbox keys).
- **Entry points:**
  - `npm run jobs:run [-- <job>]` (CLI);
  - `POST /api/v1/system/jobs/run`, bounded to a fixed list of jobs;
  - since Phase 8, `POST /api/v1/system/jobs/tick` and `npm run
    scheduler:tick`, which run only what `job_schedules` says is due
    (BACKUP.md §7).

  In-process timers stay as a best-effort fallback.
- **Correctness at run time.** Each job reads current state when it runs,
  so a cancelled request is never reminded. Recipients are resolved when
  sending.
- **Not yet operational.** Phase 8 built durable schedules, but nothing is
  scheduled in production until an external scheduler is configured and
  observed running (X-04).
- **The HTTP triggers** are disabled (404) unless `JOB_RUNNER_TOKEN` is set
  to at least 32 characters. Since Phase 8 they take a signed request
  (HMAC-SHA256 over timestamp, nonce and body; 5-minute window; single-use
  nonce) instead of the Phase 6 bearer token, which no caller had used.
  User sessions can't use them. Runs are recorded in `job_runs` with
  `trigger = HTTP` (there is no user actor to audit).

Registered jobs: `rotation.accrual`, `rotation.expiry-reminders`,
`leave.reminders`, `attendance.missing-submissions`,
`gate_pass.overdue-returns` (new), `workforce.document-expiry` (new;
employee-visible document types only, HR thresholds 30/7/1),
`notifications.announcements` (scheduled publishing). The three earlier
per-module timers were replaced by one runner timer (5 min). A job of a
DISABLED or MAINTENANCE module is skipped. Phase 8 added
`notifications.outbox`, `backup.full`, `backup.database`, `backup.archive`
and `backup.overdue-check` (scheduled only; BACKUP.md §7).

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
- **Editing.** Drafts can change freely. Published announcements keep their
  audience and publication time (people were already notified); text,
  priority and expiry can change, with revision checks. Archiving hides it.
- **UI scope.** `/announcements` lets publishers create drafts (title, text,
  priority, publish and expiry time), publish and archive. Audience by
  department or role and editing are available in the API but not yet in
  the page.

## 7. Future email (Phase 10 boundary)

- **Channels are providers** behind the outbox. A future `EMAIL` channel
  would be a company system sender configured by IT. It would never use an
  individual employee's Outlook mailbox.
- **Company Mail is separate.** Turning it, or any external provider, off
  never affects in-app delivery.

## 8. Coverage added in Phase 6

| Event | Recipients | When |
|---|---|---|
| `GATE_PASS_SUBMITTED` | Approvers at the site (`gate_pass.approve`), not the requester | Submit |
| `GATE_PASS_APPROVED` (to requester) | The requester (guards were already told) | Approve |
| `GATE_PASS_REJECTED` | The requester (number only; never the reason) | Reject |
| `GATE_PASS_RETURN_OVERDUE` | Requester and site approvers, once per pass | Job |
| `DEMAND_INITIAL_DECIDED` | The requester (approved or rejected) | Initial review completes |
| `DOCUMENT_EXPIRING` | The employee | Job |
| `ANNOUNCEMENT_PUBLISHED` | The announcement's audience | Publish or scheduled time |

Every literal event type produced for IN_APP is registered
(`test/notifications-phase6.test.js` scans the source).

## 9. Notification Management (`/cms/notifications`)

Phase 9 adds **Notification wording** for registered optional in-app events.
Administrators with `notifications.manage` can change the title and summary,
preview using synthetic data, inspect recent revisions and restore defaults.
Writes require step-up authentication. Each version is appended and audited.
The version effective when a notification was created determines its wording.

Available placeholders come from the event registry and include the default
event title and category. Selected attendance events allow a validated date.
A missing value falls back to the original field. Mandatory notices and
lock-screen push text use the standard registry wording. Recipient filtering
and the current record link rules apply before any custom wording is rendered.

`notifications.manage` (CEO, IT Manager). Shows:

- channel states: In-app Configured; Push Configured or Not configured;
  WhatsApp Simulated or Configured ("production delivery not verified");
  Email Not available;
- 7-day delivery counts by channel and status (real outbox counts, nothing
  else);
- failed and uncertain deliveries (metadata only; no payload or phone
  number). **Retry is offered only for FAILED rows of an external or
  background channel.** UNCERTAIN rows are never resent from here, because
  the message may already have arrived;
- company defaults (audited as `NOTIFICATION_DEFAULTS_CHANGED`; retries as
  `NOTIFICATION_RETRIED`);
- background job runs and the event catalog.

**Templates are deferred.** Wording lives with each module's registry entry
(trusted code). An administrator template editor would need a safe,
non-executable template format and review; it is recorded in
TRACEABILITY as deferred, not built.

## 10. Verification status

| Capability | Status |
|---|---|
| In-app center, read state, preferences, defaults, Action Center, announcements, admin | Implemented and tested (API, UI, browser: 8 synthetic roles at 390–1440px, TESTING.md) |
| Web Push delivery logic | Tested with a fake push service; **no VAPID keys configured; not verified on a real device or in production** |
| WhatsApp | Unchanged; simulated unless an official provider is configured |
| Email | Not implemented |
| Scheduled reminders | Run by the in-process timer, the CLI and the signed endpoints; durable schedules exist (Phase 8) but **no production scheduler is configured (X-04)** |

## 11. Performance (T-01, synthetic)

`npm test -- test/perf/synthetic-load.perf.js` (disposable database on the
isolated test cluster): 2,000 employees, 120,000 attendance records, 3,000
gate passes, 300,000 notifications (150 per user), 90,000 reads. Laptop,
median of 7:

| Endpoint | Median |
|---|---|
| `/notifications/unread-count`, `/notifications` (incl. unread, search) | 4–7 ms |
| `/dashboard` | 3 ms |
| `/actions` (site manager) | 8 ms |
| `/actions/summary` (CEO) | 154 ms |
| `/actions`, `/dashboard/attention` (HR) | ~285 ms |
| `/workforce-insights/setup` (HR) | 283 ms |
| `/workforce-insights/overview` (CEO) | 352 ms |

The feed and unread-count plans use `notification_outbox_recipient_user_id_index`
and `notification_outbox_role_feed` (under 0.4 ms). HR's Action Center cost
is the setup classification of every employee (batched queries, not N+1).
No new index is justified by these plans. Revisit (cache the setup summary)
if a site grows well beyond a few thousand employees.
