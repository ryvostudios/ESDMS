import { Link } from "react-router-dom";
import { useAuth } from "../../core/auth/AuthContext.jsx";
import { useWidgetData } from "../../core/dashboard/use-widget-data.js";
import { WidgetState } from "../../core/dashboard/WidgetFrame.jsx";
import styles from "../../core/dashboard/Dashboard.module.css";
import { formatDate } from "../../shared/utilities/datetime.js";
import { attendanceApi } from "./api.js";

const todayIso = () => new Date().toLocaleDateString("en-CA");
const CATEGORY = { PRESENT: "Present", ABSENT: "Absent", LEAVE: "Leave", ROTATION: "Rotation", OFF_DUTY: "Off duty", PUBLIC_HOLIDAY: "Public holiday", HALF_DAY: "Half day", OTHER: "Other", UNMARKED: "Not marked" };

// Admin Lead workspace: today's sheet at the user's site, one tap away.
export function SheetTodayWidget() {
  const { user } = useAuth();
  const date = todayIso();
  const state = useWidgetData(async () => {
    const [sheet, overview] = await Promise.all([
      attendanceApi.sheet(user.siteId, date).then((r) => r.data),
      attendanceApi.overview(user.siteId, date, date.slice(0, 7)).then((r) => r.data).catch(() => null),
    ]);
    return { sheet, overview };
  }, [user.siteId, date]);
  return (
    <WidgetState state={state}>
      {({ sheet, overview }) => {
        const finalized = sheet.session?.status === "FINALIZED";
        const unmarked = sheet.total - sheet.marked;
        return (
          <>
            <div className={styles.stats}>
              <div className={styles.stat}><span className={styles.statValue}>{sheet.marked}/{sheet.total}</span><span className={styles.statLabel}>marked today</span></div>
              <div className={styles.stat}><span className={styles.statValue}>{unmarked}</span><span className={styles.statLabel}>not marked</span></div>
              {overview && <div className={styles.stat}><span className={styles.statValue}>{overview.missing.length}</span><span className={styles.statLabel}>earlier days missing</span></div>}
              {overview && overview.pendingCorrections > 0 && <div className={styles.stat}><span className={styles.statValue}>{overview.pendingCorrections}</span><span className={styles.statLabel}>corrections waiting</span></div>}
            </div>
            <div className={styles.progress} role="progressbar" aria-label="Today's attendance completion" aria-valuemin={0} aria-valuemax={sheet.total} aria-valuenow={sheet.marked}>
              <span style={{ width: `${sheet.total ? (sheet.marked / sheet.total) * 100 : 0}%` }} />
            </div>
            {sheet.total === 0 && <p className={styles.empty}>Nobody at your site is enrolled in attendance today.</p>}
            {finalized ? <p className={styles.notice}>Today's sheet is finalized.</p> : sheet.total > 0 && (
              <div className={styles.links}><Link className={[styles.link, styles.primaryLink].join(" ")} to="/attendance">{sheet.session ? "Continue today's sheet" : "Take today's attendance"}</Link></div>
            )}
            {overview?.departments?.length > 1 && (
              <ul className={styles.list} aria-label="By department">
                {overview.departments.map((d) => <li key={d.department} className={styles.item}><span>{d.department}</span><span className={styles.meta}>{d.total - (d.counts.UNMARKED ?? 0)}/{d.total} marked</span></li>)}
              </ul>
            )}
            {overview?.missing?.length > 0 && <p className={styles.warning}>Not finalized: {overview.missing.slice(0, 5).map((m) => formatDate(m.date)).join(", ")}{overview.missing.length > 5 ? "…" : ""}</p>}
          </>
        );
      }}
    </WidgetState>
  );
}

// Employee: today's attendance and this month at a glance.
export function MyDayWidget() {
  const state = useWidgetData(() => attendanceApi.me(todayIso().slice(0, 7)).then((r) => r.data));
  return (
    <WidgetState state={state}>
      {(m) => {
        const day = m.days.find((d) => d.date === m.today);
        const open = m.corrections.filter((c) => c.status === "PENDING").length;
        return (
          <>
            <div className={styles.stats}>
              <div className={styles.stat}><span className={styles.statValue}>{day?.status ? day.status.label : day ? "Draft" : "—"}</span><span className={styles.statLabel}>today{day && !day.finalized ? " (not finalized yet)" : ""}</span></div>
              {Object.entries(m.summary).slice(0, 3).map(([k, v]) => <div key={k} className={styles.stat}><span className={styles.statValue}>{v}</span><span className={styles.statLabel}>{CATEGORY[k] ?? k} this month</span></div>)}
            </div>
            {open > 0 && <p className={styles.notice}>{open} correction request(s) waiting for a decision.</p>}
            <div className={styles.links}><Link className={styles.link} to="/attendance/me">My calendar</Link><Link className={styles.link} to="/attendance/me">Request a correction</Link></div>
          </>
        );
      }}
    </WidgetState>
  );
}
