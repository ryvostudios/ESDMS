import { remindMissingSubmissions } from "../../modules/attendance/attendance.jobs.js";
import { remindOverdueReturns } from "../../modules/gate-pass/gate-pass.jobs.js";
import { runLeaveReminders } from "../../modules/leave/leave.jobs.js";
import { runAccrual } from "../../modules/rotation/rotation.accrual.js";
import { remindExpiringDocuments } from "../../modules/workforce/workforce.jobs.js";
import { publishDueAnnouncements } from "../notifications/announcements.service.js";
import { remindExpiring } from "../entitlements/reminders.js";
import { addDays } from "../entitlements/ledger.js";
import { enqueue, overdueCheck } from "../../modules/backup/backup.jobs.js";
import { processOnce as drainOutbox } from "../notifications/outbox.processor.js";
import { resumePendingOperations } from "../../modules/cms/data-management.js";

// Registered background jobs (docs/v2/NOTIFICATIONS.md §5). Each reads
// current state when it runs and is idempotent (outbox keys / unique lots),
// so re-running, overlapping triggers or a late scheduler are all safe. The
// owning module's availability is checked by the runner.
// `schedule` is the default persistent schedule (created DISABLED; an
// administrator enables it). `scheduledOnly` jobs never run from the
// in-process timer: they run only when their schedule is enabled and due.
export const JOBS = [
  { id: "rotation.accrual", module: "rotation", schedule: { cadence: "INTERVAL", interval: 60 }, run: ({ today }) => runAccrual({ today }) },
  { id: "rotation.expiry-reminders", module: "rotation", schedule: { cadence: "DAILY", time: "08:00" }, run: async ({ today }) => ({ sent: await remindExpiring("ROTATION", today) }) },
  { id: "leave.reminders", module: "leave", schedule: { cadence: "DAILY", time: "08:00" }, run: ({ today }) => runLeaveReminders(today) },
  { id: "attendance.missing-submissions", module: "attendance", schedule: { cadence: "DAILY", time: "09:00" }, run: async ({ today }) => ({ reminded: await remindMissingSubmissions(addDays(today, -1)) }) },
  { id: "gate_pass.overdue-returns", module: "gate_pass", schedule: { cadence: "DAILY", time: "09:00" }, run: (ctx) => remindOverdueReturns(ctx) },
  { id: "workforce.document-expiry", module: "workforce", schedule: { cadence: "DAILY", time: "08:00" }, run: (ctx) => remindExpiringDocuments(ctx) },
  { id: "notifications.announcements", module: "notifications", schedule: { cadence: "INTERVAL", interval: 15 }, run: (ctx) => publishDueAnnouncements(ctx) },
  // For hosts where the API sleeps: drains the durable outbox once.
  { id: "notifications.outbox", module: "notifications", schedule: { cadence: "INTERVAL", interval: 5 }, scheduledOnly: true, run: async () => { await drainOutbox(); return {}; } },
  { id: "backup.full", module: "backup", schedule: { cadence: "WEEKLY", weekday: 0, time: "02:00" }, scheduledOnly: true, run: enqueue("FULL") },
  { id: "backup.database", module: "backup", schedule: { cadence: "DAILY", time: "01:30" }, scheduledOnly: true, run: enqueue("DATABASE_ONLY") },
  { id: "backup.archive", module: "backup", schedule: { cadence: "WEEKLY", weekday: 0, time: "03:00" }, scheduledOnly: true, run: enqueue("ARCHIVE") },
  { id: "backup.overdue-check", module: "backup", schedule: { cadence: "DAILY", time: "10:00" }, scheduledOnly: true, run: overdueCheck },
  // V2.1 Phase E: finish file clean-up for any data operation interrupted after its database commit.
  { id: "data_management.resume", module: "system_administration", schedule: { cadence: "INTERVAL", interval: 15 }, run: () => resumePendingOperations() },
];
