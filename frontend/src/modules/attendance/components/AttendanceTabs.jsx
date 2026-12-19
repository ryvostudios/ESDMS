import { NavLink } from "react-router-dom";
import { useAuth } from "../../../core/auth/AuthContext.jsx";
import styles from "../pages/Attendance.module.css";

const VIEW = ["attendance.view_department", "attendance.view_site", "attendance.view_all", "attendance.mark", "attendance.finalize", "attendance.correct", "attendance.corrections.review", "attendance.export", "attendance.audit.view", "attendance.policy.manage", "attendance.eligibility.manage"];
const TABS = [
  { to: "/attendance", label: "Daily sheet", end: true, any: VIEW },
  { to: "/attendance/overview", label: "Overview", any: VIEW },
  { to: "/attendance/corrections", label: "Corrections", any: ["attendance.corrections.review", "attendance.audit.view"] },
  { to: "/attendance/reports", label: "Reports", any: ["attendance.export"] },
  { to: "/attendance/settings", label: "Settings", any: ["attendance.policy.manage", "attendance.eligibility.manage"] },
];

// Section navigation for attendance staff. Each tab shows only with its
// permission (the server checks again on every request).
export function AttendanceTabs() {
  const { hasPermission } = useAuth();
  return (
    <nav className={styles.tabs} aria-label="Attendance sections">
      <h1 className={styles.title}>Attendance</h1>
      <div className={styles.tabList}>
        {TABS.filter((tab) => hasPermission(...tab.any)).map((tab) => (
          <NavLink key={tab.to} to={tab.to} end={tab.end} className={({ isActive }) => [styles.tab, isActive ? styles.tabActive : ""].join(" ")}>{tab.label}</NavLink>
        ))}
      </div>
    </nav>
  );
}

export const ATTENDANCE_VIEW_PERMISSIONS = VIEW;
