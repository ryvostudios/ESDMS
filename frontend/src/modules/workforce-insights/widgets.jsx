import { Link } from "react-router-dom";
import { useWidgetData } from "../../core/dashboard/use-widget-data.js";
import { WidgetState } from "../../core/dashboard/WidgetFrame.jsx";
import styles from "../../core/dashboard/Dashboard.module.css";
import { DonutChart } from "../../shared/components/charts/Charts.jsx";
import { formatDate } from "../../shared/utilities/datetime.js";
import { BUCKETS, BUCKET_LABEL, insightsApi } from "./api.js";

export function SummaryWidget() {
  const state = useWidgetData(() => insightsApi.overview({ period: "TODAY" }).then((r) => r.data));
  return (
    <WidgetState state={state}>
      {(o) => (
        <>
          <div className={styles.stats}>
            <div className={styles.stat}><span className={styles.statValue}>{o.summary.totalActive}</span><span className={styles.statLabel}>active employees</span></div>
            <div className={styles.stat}><span className={styles.statValue}>{o.summary.expectedAvailable}</span><span className={styles.statLabel}>expected available</span></div>
            <div className={styles.stat}><span className={styles.statValue}>{o.summary.confirmedPresent}</span><span className={styles.statLabel}>confirmed present</span></div>
            {o.summary.unmarked > 0 && <div className={styles.stat}><span className={styles.statValue}>{o.summary.unmarked}</span><span className={styles.statLabel}>not marked yet</span></div>}
          </div>
          <DonutChart caption={`Workforce on ${formatDate(o.filters.date)}`} segments={BUCKETS.map((k) => ({ key: k, label: BUCKET_LABEL[k], value: o.distribution[k] })).filter((s) => s.value)} />
          {o.summary.siteShortage && <p className={styles.warning}>Expected availability is below the site's advisory minimum ({o.summary.siteMinimum}).</p>}
        </>
      )}
    </WidgetState>
  );
}

export function SetupWidget() {
  const state = useWidgetData(() => insightsApi.setup({}).then((r) => r.data));
  return (
    <WidgetState state={state}>
      {(s) => (
        <>
          <div className={styles.stats}>
            <div className={styles.stat}><span className={styles.statValue}>{s.complete}/{s.total}</span><span className={styles.statLabel}>fully set up</span></div>
          </div>
          <ul className={styles.list}>
            {Object.entries(s.counts).filter(([, n]) => n > 0).map(([k, n]) => (
              <li key={k} className={styles.item}><Link to={`/workforce/setup?issue=${k}`}>{s.issueTypes[k].label}</Link><span className={styles.count}>{n}</span></li>
            ))}
          </ul>
        </>
      )}
    </WidgetState>
  );
}

// Who's away over the next 7 days (approved absence only).
export function CalendarWidget() {
  const today = new Date().toLocaleDateString("en-CA");
  const end = new Date(Date.parse(`${today}T00:00:00Z`) + 6 * 86_400_000).toISOString().slice(0, 10);
  const state = useWidgetData(() => insightsApi.calendar({ from: today, to: end }).then((r) => r.data));
  return (
    <WidgetState state={state} empty={Object.assign((c) => !c.employees.some((e) => e.absences.some((a) => a.status === "APPROVED")), { message: "Nobody has approved time off in the next 7 days." })}>
      {(c) => (
        <ul className={styles.list}>
          {c.employees.flatMap((e) => e.absences.filter((a) => a.status === "APPROVED").map((a) => ({ e, a }))).sort((x, y) => x.a.startDate.localeCompare(y.a.startDate)).slice(0, 8).map(({ e, a }) => (
            <li key={`${e.employeeId}-${a.startDate}`} className={styles.item}><span>{e.name} · {a.category}</span><span className={styles.meta}>{formatDate(a.startDate)} – {formatDate(a.endDate)}, back {formatDate(a.returnOn)}</span></li>
          ))}
        </ul>
      )}
    </WidgetState>
  );
}
