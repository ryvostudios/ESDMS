import { Link } from "react-router-dom";
import { useAuth } from "../../core/auth/AuthContext.jsx";
import { useWidgetData } from "../../core/dashboard/use-widget-data.js";
import { WidgetState } from "../../core/dashboard/WidgetFrame.jsx";
import styles from "../../core/dashboard/Dashboard.module.css";
import { formatDate } from "../../shared/utilities/datetime.js";
import { leaveApi } from "./api.js";
import { categoryOf, days, statusOf } from "./leave-format.js";

const iso = () => new Date().toLocaleDateString("en-CA");
const nextDay = (d) => new Date(Date.parse(`${d}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

// Employee: questions, pending, upcoming time off and expected return, recent
// decisions, and balances — all from the existing leave APIs.
export function MyLeaveWidget() {
  const { hasPermission } = useAuth();
  const state = useWidgetData(async () => {
    const [mine, balances] = await Promise.all([leaveApi.mine().then((r) => r.data), leaveApi.myBalances().then((r) => r.data)]);
    return { mine, balances };
  });
  return (
    <WidgetState state={state}>
      {({ mine, balances }) => {
        const t = iso();
        const questions = mine.filter((r) => r.status === "INFO_REQUESTED");
        const pending = mine.filter((r) => ["SUBMITTED", "CANCELLATION_REQUESTED"].includes(r.status));
        const upcoming = mine.filter((r) => ["APPROVED", "CANCELLATION_REQUESTED"].includes(r.status) && r.end_date >= t).sort((a, b) => a.start_date.localeCompare(b.start_date));
        const decided = mine.filter((r) => r.decided_at && ["APPROVED", "REJECTED"].includes(r.status)).sort((a, b) => b.decided_at.localeCompare(a.decided_at)).slice(0, 3);
        const active = balances.filter((b) => b.setup === "ACTIVE");
        const expiring = active.filter((b) => b.nextExpiry).sort((a, b) => a.nextExpiry.date.localeCompare(b.nextExpiry.date))[0];
        return (
          <>
            {questions.map((q) => <p key={q.id} className={styles.warning}><strong>Question about your {categoryOf(q).toLowerCase()} request:</strong> {q.latest_question} <Link to="/workforce/me?tab=Leave">Answer</Link></p>)}
            <div className={styles.stats}>
              {active.slice(0, 3).map((b) => <div key={b.leaveTypeId} className={styles.stat}><span className={styles.statValue}>{days(b.availableDays)}</span><span className={styles.statLabel}>{b.name} available</span></div>)}
              <div className={styles.stat}><span className={styles.statValue}>{pending.length}</span><span className={styles.statLabel}>pending</span></div>
            </div>
            {!active.length && <p className={styles.meta}>No leave balance has been set up for you yet.</p>}
            {expiring && <p className={styles.warning}>{days(expiring.nextExpiry.days)} of {expiring.name} expire on {formatDate(expiring.nextExpiry.date)}.</p>}
            {upcoming.length > 0 && (
              <ul className={styles.list} aria-label="Upcoming time off">
                {upcoming.slice(0, 3).map((r) => <li key={r.id} className={styles.item}><span>{categoryOf(r)}: {formatDate(r.start_date)} – {formatDate(r.end_date)}</span><span className={styles.meta}>back {formatDate(nextDay(r.end_date))}</span></li>)}
              </ul>
            )}
            {decided.length > 0 && (
              <ul className={styles.list} aria-label="Recent decisions">
                {decided.map((r) => <li key={r.id} className={styles.item}><span>{categoryOf(r)}, {formatDate(r.start_date)}</span><span className={styles.meta}>{statusOf(r).label}</span></li>)}
              </ul>
            )}
            <div className={styles.links}>
              {hasPermission("leave.self.create") && <Link className={[styles.link, styles.primaryLink].join(" ")} to="/workforce/me?tab=Leave&apply=LEAVE">Request leave</Link>}
              {hasPermission("leave.self.create") && hasPermission("rotation.self.view") && <Link className={styles.link} to="/workforce/me?tab=Leave&apply=ROTATION">Request rotation</Link>}
              <Link className={styles.link} to="/workforce/me?tab=Leave">My requests</Link>
            </div>
          </>
        );
      }}
    </WidgetState>
  );
}

// Reviewers: the queue at a glance (counts only; details open in Leave Review).
export function LeaveReviewWidget() {
  const { hasPermission } = useAuth();
  const hr = hasPermission("leave.review", "leave.review_department", "leave.approve");
  const state = useWidgetData(() => leaveApi.queue(hr ? { status: "OPEN" } : { status: "OPEN", stage: "MINE" }).then((r) => r.data));
  return (
    <WidgetState state={state} empty={Object.assign((d) => d.filter((r) => !r.own).length === 0, { message: "No requests are waiting." })}>
      {(rows) => {
        const others = rows.filter((r) => !r.own);
        const n = (pred) => others.filter(pred).length;
        return (
          <div className={styles.stats}>
            {hr && <div className={styles.stat}><span className={styles.statValue}>{n((r) => r.status === "SUBMITTED" && r.review_stage === "HR")}</span><span className={styles.statLabel}>awaiting HR</span></div>}
            <div className={styles.stat}><span className={styles.statValue}>{n((r) => r.status === "SUBMITTED" && r.review_stage === "UM")}</span><span className={styles.statLabel}>with Upper Management</span></div>
            <div className={styles.stat}><span className={styles.statValue}>{n((r) => r.status === "INFO_REQUESTED")}</span><span className={styles.statLabel}>waiting for employees</span></div>
            {hr && <div className={styles.stat}><span className={styles.statValue}>{n((r) => r.status === "CANCELLATION_REQUESTED")}</span><span className={styles.statLabel}>cancellations</span></div>}
          </div>
        );
      }}
    </WidgetState>
  );
}
