import { remindMissingSubmissions } from "../../modules/attendance/attendance.jobs.js";
import { remindOverdueReturns } from "../../modules/gate-pass/gate-pass.jobs.js";
import { runLeaveReminders } from "../../modules/leave/leave.jobs.js";
import { runAccrual } from "../../modules/rotation/rotation.accrual.js";
import { remindExpiringDocuments } from "../../modules/workforce/workforce.jobs.js";
import { publishDueAnnouncements } from "../notifications/announcements.service.js";
import { remindExpiring } from "../entitlements/reminders.js";
import { addDays } from "../entitlements/ledger.js";

// Registered background jobs (docs/v2/NOTIFICATIONS.md §5). Each reads
// current state when it runs and is idempotent (outbox keys / unique lots),
// so re-running, overlapping triggers or a late scheduler are all safe. The
// owning module's availability is checked by the runner.
export const JOBS = [
  { id: "rotation.accrual", module: "rotation", run: ({ today }) => runAccrual({ today }) },
  { id: "rotation.expiry-reminders", module: "rotation", run: async ({ today }) => ({ sent: await remindExpiring("ROTATION", today) }) },
  { id: "leave.reminders", module: "leave", run: ({ today }) => runLeaveReminders(today) },
  { id: "attendance.missing-submissions", module: "attendance", run: async ({ today }) => ({ reminded: await remindMissingSubmissions(addDays(today, -1)) }) },
  { id: "gate_pass.overdue-returns", module: "gate_pass", run: (ctx) => remindOverdueReturns(ctx) },
  { id: "workforce.document-expiry", module: "workforce", run: (ctx) => remindExpiringDocuments(ctx) },
  { id: "notifications.announcements", module: "notifications", run: (ctx) => publishDueAnnouncements(ctx) },
];
// Reserved for Phase 8: "backup.weekly" (registered when backups exist).
