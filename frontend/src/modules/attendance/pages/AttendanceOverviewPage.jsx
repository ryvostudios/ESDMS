import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { useAuth } from "../../../core/auth/AuthContext.jsx";
import { Input, Select } from "../../../shared/components/FormField.jsx";
import { KpiCard } from "../../../shared/components/KpiCard.jsx";
import { ErrorState, LoadingState } from "../../../shared/components/StatePanel.jsx";
import { attendanceApi } from "../api.js";
import { CATEGORY_LABEL, CATEGORY_ORDER, localToday } from "../attendance-format.js";
import { AttendanceTabs } from "../components/AttendanceTabs.jsx";
import styles from "./Attendance.module.css";

const COLORS = { PRESENT: "#1f8a4c", ABSENT: "#c43d3d", LEAVE: "#2f6fd6", ROTATION: "#7a4fd0", HALF_DAY: "#d9921a", OFF_DUTY: "#6b7785", PUBLIC_HOLIDAY: "#0f8b8d", OTHER: "#a0782b", UNMARKED: "#d5dbe1" };

// Recorded attendance only. Scheduled leave is shown as its own number and
// never counted as attendance; missing sheets are listed, not guessed.
export function AttendanceOverviewPage() {
  const { user } = useAuth();
  const [sites, setSites] = useState([]);
  const [siteId, setSiteId] = useState(user.siteId);
  const [date, setDate] = useState(localToday());
  const [data, setData] = useState(null);
  const [error, setError] = useState("");

  useEffect(() => { attendanceApi.sites().then((r) => setSites(r.data)).catch(() => {}); }, []);
  useEffect(() => {
    let active = true;
    attendanceApi.overview(siteId, date, date.slice(0, 7)).then((r) => { if (active) { setData(r.data); setError(""); } }).catch((e) => active && setError(e.message));
    return () => { active = false; };
  }, [siteId, date]);

  return (
    <div className={styles.page}>
      <AttendanceTabs />
      <div className={styles.controls}>
        {sites.length > 1 && (
          <label className={styles.control}>Site
            <Select value={siteId} onChange={(e) => setSiteId(e.target.value)}>{sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select>
          </label>
        )}
        <label className={styles.control}>Date<Input type="date" value={date} max={localToday()} onChange={(e) => e.target.value && setDate(e.target.value)} /></label>
      </div>
      {error && <ErrorState title="Overview unavailable" message={error} />}
      {!error && (!data || data.siteId !== siteId || data.date !== date) && <LoadingState message="Loading attendance overview…" />}
      {data && data.siteId === siteId && data.date === date && <OverviewBody data={data} />}
    </div>
  );
}

function OverviewBody({ data }) {
  const c = data.counts;
  const submission = data.session?.status === "FINALIZED" ? "Finalized" : data.session ? "Draft (not finalized)" : "Not started";
  const maxDay = Math.max(1, ...data.trend.map((d) => Object.values(d.counts).reduce((a, b) => a + b, 0)));
  return (
    <>
      <section className={styles.grid} aria-label={`Attendance on ${data.date}`}>
        <KpiCard label="Expected (enrolled)" value={data.expected} />
        <KpiCard label="Present" value={(c.PRESENT ?? 0) + (c.HALF_DAY ?? 0)} context={c.HALF_DAY ? `${c.HALF_DAY} half day` : undefined} tone="success" />
        <KpiCard label="Absent" value={c.ABSENT ?? 0} tone={c.ABSENT ? "danger" : "neutral"} />
        <KpiCard label="On leave (recorded)" value={c.LEAVE ?? 0} context={data.scheduledLeave !== null ? `${data.scheduledLeave} scheduled` : "leave info unavailable"} />
        <KpiCard label="On rotation (recorded)" value={c.ROTATION ?? 0} />
        <KpiCard label="Unmarked" value={c.UNMARKED ?? 0} tone={c.UNMARKED ? "warning" : "neutral"} />
        <KpiCard label="Sheet" value={submission} />
        <KpiCard label="Pending corrections" value={data.pendingCorrections} tone={data.pendingCorrections ? "warning" : "neutral"} />
      </section>
      <p className={styles.meta}><Link to="/attendance">Open the daily sheet</Link> to see each employee.</p>

      <section className={styles.card} aria-labelledby="ov-dept">
        <h2 id="ov-dept" style={{ margin: 0, fontSize: "var(--text-lg)" }}>By department</h2>
        {data.departments.length === 0 ? <p className={styles.meta}>Nobody is expected on this date.</p> : (
          <div className={styles.tableWrap}>
            <table className={styles.table}>
              <thead><tr><th>Department</th><th>Expected</th><th>Breakdown</th></tr></thead>
              <tbody>
                {data.departments.map((d) => (
                  <tr key={d.department}>
                    <td>{d.department}</td><td>{d.total}</td>
                    <td>
                      <div className={styles.stack} role="img" aria-label={CATEGORY_ORDER.filter((k) => d.counts[k]).map((k) => `${CATEGORY_LABEL[k]} ${d.counts[k]}`).join(", ")}>
                        {CATEGORY_ORDER.filter((k) => d.counts[k]).map((k) => <span key={k} style={{ width: `${(d.counts[k] / d.total) * 100}%`, background: COLORS[k] }} />)}
                      </div>
                      <span className={styles.meta}>{CATEGORY_ORDER.filter((k) => d.counts[k]).map((k) => `${CATEGORY_LABEL[k]} ${d.counts[k]}`).join(" · ")}</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className={styles.card} aria-labelledby="ov-trend">
        <h2 id="ov-trend" style={{ margin: 0, fontSize: "var(--text-lg)" }}>Finalized attendance in {data.month}</h2>
        {data.trend.length === 0 ? <p className={styles.meta}>No finalized attendance this month yet.</p> : (
          <>
            <div className={styles.bars} role="img" aria-label={`Daily finalized attendance for ${data.month}`}>
              {data.trend.map((day) => (
                <div key={day.date} className={styles.bar} title={`${day.date}: ${Object.entries(day.counts).map(([k, n]) => `${CATEGORY_LABEL[k]} ${n}`).join(", ")}`}>
                  {CATEGORY_ORDER.filter((k) => day.counts[k]).map((k) => <span key={k} style={{ height: `${(day.counts[k] / maxDay) * 110}px`, background: COLORS[k] }} />)}
                </div>
              ))}
            </div>
            <ul className={styles.legend}>{CATEGORY_ORDER.filter((k) => k !== "UNMARKED").map((k) => <li key={k}><span className={styles[`dot${k}`]} aria-hidden="true" />{CATEGORY_LABEL[k]}</li>)}</ul>
            <div className={styles.tableWrap}>
              <table className={styles.table}>
                <caption className={styles.srOnly}>Finalized attendance per day</caption>
                <thead><tr><th>Date</th>{CATEGORY_ORDER.filter((k) => k !== "UNMARKED").map((k) => <th key={k}>{CATEGORY_LABEL[k]}</th>)}</tr></thead>
                <tbody>{data.trend.map((day) => <tr key={day.date}><td>{day.date}</td>{CATEGORY_ORDER.filter((k) => k !== "UNMARKED").map((k) => <td key={k}>{day.counts[k] ?? 0}</td>)}</tr>)}</tbody>
              </table>
            </div>
          </>
        )}
      </section>

      <section className={styles.card} aria-labelledby="ov-missing">
        <h2 id="ov-missing" style={{ margin: 0, fontSize: "var(--text-lg)" }}>Missing submissions</h2>
        {data.missing.length === 0 ? <p className={styles.meta}>Every day with enrolled employees has a finalized sheet.</p> : (
          <ul className={styles.reviewList}>{data.missing.map((m) => <li key={m.date}>{m.date}: {m.expected} expected, sheet {m.state}</li>)}</ul>
        )}
      </section>
    </>
  );
}
