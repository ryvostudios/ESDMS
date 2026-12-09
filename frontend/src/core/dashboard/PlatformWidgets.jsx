import { Link } from "react-router-dom";
import { listNotifications } from "../api/notifications.js";
import { useModuleStates } from "../modules/ModuleStatesContext.jsx";
import { formatDateTime } from "../../shared/utilities/datetime.js";
import { dashboardApi } from "./api.js";
import styles from "./Dashboard.module.css";
import { useWidgetData } from "./use-widget-data.js";
import { WidgetState } from "./WidgetFrame.jsx";

// Always shown: what's waiting for this user, from each module's own counters.
export function AttentionWidget() {
  const state = useWidgetData(() => dashboardApi.attention().then((r) => r.data));
  return (
    <WidgetState state={state} empty={Object.assign((d) => d.length === 0, { message: "You're all caught up." })}>
      {(items) => (
        <ul className={styles.list}>
          {items.map((a) => (
            <li key={a.id} className={styles.item}>
              <Link to={a.to}>{a.label}</Link>
              {a.error ? <span className={styles.meta}>Couldn't check right now</span> : <span className={styles.count}>{a.count}</span>}
            </li>
          ))}
        </ul>
      )}
    </WidgetState>
  );
}

const NOTICE = {
  LEAVE_APPROVED: "Your request was approved", LEAVE_REJECTED: "Your request wasn't approved", LEAVE_INFO_REQUESTED: "A question about your request",
  LEAVE_REQUEST_SUBMITTED: "New leave request to review", ROTATION_REQUEST_SUBMITTED: "New rotation request to review", LEAVE_REQUEST_TRANSFERRED: "A request was transferred to you",
  LEAVE_EMPLOYEE_RESPONDED: "An employee answered your question", LEAVE_CANCELLATION_DECIDED: "Cancellation decided", ROTATION_ENTITLEMENT_EARNED: "You earned rotation days",
  ENTITLEMENT_EXPIRING: "Entitlement expiring soon", LEAVE_UPCOMING: "Your leave starts soon", ROTATION_UPCOMING: "Your rotation starts soon",
  ATTENDANCE_CORRECTION_DECIDED: "Attendance correction decided", GATE_PASS_APPROVED: "Gate pass approved",
};
const noticeLabel = (t) => NOTICE[t] ?? (t ?? "").toLowerCase().replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());

const STATE_LABEL = { ENABLED: "On", READ_ONLY: "Read-only", MAINTENANCE: "Maintenance", DISABLED: "Off" };

// IT Manager / CEO: module availability (no business data).
export function SystemWidget() {
  const { modules } = useModuleStates();
  const implemented = (modules ?? []).filter((m) => m.status === "implemented" && !m.core);
  const restricted = implemented.filter((m) => m.state !== "ENABLED");
  return (
    <>
      <div className={styles.stats}>
        <div className={styles.stat}><span className={styles.statValue}>{implemented.length - restricted.length}</span><span className={styles.statLabel}>modules on</span></div>
        <div className={styles.stat}><span className={styles.statValue}>{restricted.length}</span><span className={styles.statLabel}>restricted</span></div>
      </div>
      {restricted.length > 0 && (
        <ul className={styles.list}>{restricted.map((m) => <li key={m.id} className={styles.item}><span>{m.name}</span><span className={styles.meta}>{STATE_LABEL[m.state] ?? m.state}</span></li>)}</ul>
      )}
      <div className={styles.links}><Link className={styles.link} to="/cms/modules">Module Management</Link><Link className={styles.link} to="/cms/overview">System Overview</Link></div>
    </>
  );
}

export function RecentNotificationsWidget() {
  const state = useWidgetData(() => listNotifications().then((r) => r.data.slice(0, 5)));
  return (
    <WidgetState state={state} empty={Object.assign((d) => d.length === 0, { message: "No notifications yet." })}>
      {(items) => (
        <ul className={styles.list}>
          {items.map((n) => <li key={n.id} className={styles.item}><span>{noticeLabel(n.eventType)}</span><span className={styles.meta}>{formatDateTime(n.createdAt)}</span></li>)}
        </ul>
      )}
    </WidgetState>
  );
}
