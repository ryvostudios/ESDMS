import { useCallback, useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useAuth } from "../../../core/auth/AuthContext.jsx";
import { apiClient } from "../../../core/api/client.js";
import { buildQuery } from "../../../core/api/query.js";
import { Button } from "../../../shared/components/Button.jsx";
import { Dialog } from "../../../shared/components/Dialog.jsx";
import { ErrorState, LoadingState } from "../../../shared/components/StatePanel.jsx";
import { DonutChart, StackedBars, TrendColumns } from "../../../shared/components/charts/Charts.jsx";
import { formatDate } from "../../../shared/utilities/datetime.js";
import { downloadBlob } from "../../../shared/utilities/download.js";
import { BUCKETS, BUCKET_LABEL, insightsApi } from "../api.js";
import { InsightFilters } from "../components/InsightFilters.jsx";
import styles from "../Insights.module.css";

const clean = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== ""));

// Combined HR/UM workforce overview. Every figure comes from the server's
// single per-employee classification for the selected date and scope.
export function WorkforceOverviewPage() {
  const [params, setParams] = useSearchParams();
  const filters = Object.fromEntries(params.entries());
  const setFilters = (f) => setParams(clean(f), { replace: true });
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [drill, setDrill] = useState(null);
  const closeDrill = useCallback(() => setDrill(null), []);
  const key = params.toString();
  const load = useCallback(() => {
    setError(null);
    return insightsApi.overview(Object.fromEntries(new URLSearchParams(key))).then((r) => setData(r.data)).catch((e) => setError(e.message));
  }, [key]);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, [load]);

  return (
    <div className={styles.page}>
      <div className={styles.header}>
        <div>
          <h1 className={styles.title}>Workforce overview</h1>
          {data && <p className={styles.subtitle}>{formatDate(data.filters.date)} · {data.filters.siteId ? "selected site" : "all sites in your scope"}{data.filters.departmentId ? " · one department" : ""}</p>}
        </div>
      </div>
      <InsightFilters value={filters} onChange={setFilters} />
      {data && <Exports filters={data.filters} />}
      {error && <ErrorState message={error} onRetry={load} />}
      {!data && !error && <LoadingState message="Loading the workforce overview…" />}
      {data && <Overview data={data} onDrill={(bucket, label) => setDrill({ bucket, label })} />}
      {drill && <PeopleDialog filters={{ ...filters, bucket: drill.bucket }} label={drill.label} onClose={closeDrill} />}
    </div>
  );
}

function Kpi({ label, value, bucket, onDrill }) {
  if (value === null || value === undefined) return <div className={[styles.kpi, styles.kpiStatic].join(" ")}><span className={styles.kpiValue}>—</span><span className={styles.kpiLabel}>{label} (unavailable)</span></div>;
  if (!bucket) return <div className={[styles.kpi, styles.kpiStatic].join(" ")}><span className={styles.kpiValue}>{value}</span><span className={styles.kpiLabel}>{label}</span></div>;
  return <button type="button" className={styles.kpi} onClick={() => onDrill(bucket, label)} aria-label={`${label}: ${value}. Show who.`}><span className={styles.kpiValue}>{value}</span><span className={styles.kpiLabel}>{label}</span></button>;
}

function Overview({ data, onDrill }) {
  const s = data.summary;
  const unavailable = Object.entries(data.sources).filter(([, on]) => !on).map(([k]) => k);
  return (
    <>
      {unavailable.length > 0 && <p className={styles.notice}>{unavailable.map((m) => m[0].toUpperCase() + m.slice(1)).join(", ")} {unavailable.length > 1 ? "are" : "is"} unavailable, so related figures are hidden rather than shown as zero.</p>}
      <div className={styles.kpis}>
        <Kpi label="Active employees" value={s.totalActive} />
        <Kpi label="Expected available" value={s.expectedAvailable} bucket="expected_available" onDrill={onDrill} />
        <Kpi label="Confirmed present" value={s.confirmedPresent} bucket="present" onDrill={onDrill} />
        <Kpi label="Confirmed absent" value={s.confirmedAbsent} bucket="absent" onDrill={onDrill} />
        <Kpi label="On approved leave" value={s.onApprovedLeave} />
        <Kpi label="On scheduled rotation" value={s.onScheduledRotation} />
        <Kpi label="Off duty" value={s.offDuty} bucket="off_duty" onDrill={onDrill} />
        <Kpi label="Not marked yet" value={data.sources.attendance ? s.unmarked : null} bucket="unmarked" onDrill={onDrill} />
        <Kpi label="In attendance" value={s.attendanceEligible} />
        <Kpi label="Not in attendance" value={data.sources.attendance ? s.notEnrolled : null} bucket="not_enrolled" onDrill={onDrill} />
      </div>
      {s.siteShortage && <p className={styles.warning}>Expected availability ({s.expectedAvailable}) is below the site's advisory minimum ({s.siteMinimum}).</p>}
      <div className={styles.grid}>
        <section className={styles.card}>
          <h2 className={styles.cardTitle}>Where everyone is</h2>
          <DonutChart caption={`Status on ${formatDate(data.filters.date)}`} segments={BUCKETS.map((k) => ({ key: k, label: BUCKET_LABEL[k], value: data.distribution[k] })).filter((x) => x.value || ["present", "unmarked"].includes(x.key))} />
          <details><summary className={styles.meta}>What each status means</summary>
            <dl className={styles.definitions}>{Object.entries(data.definitions).map(([k, v]) => <div key={k}><dt>{BUCKET_LABEL[k] ?? "Expected available"}</dt><dd>{v}</dd></div>)}</dl>
          </details>
        </section>
        <section className={styles.card}>
          <h2 className={styles.cardTitle}>Availability by department</h2>
          <StackedBars caption="Expected available = here (marked present, or not in attendance) + not marked yet. Away = confirmed or approved absence. A black line marks an advisory minimum."
            rows={data.departments.map((d) => ({ label: `${d.department} — ${d.available} of ${d.total} expected available`, total: d.total, marker: d.minimum, note: d.shortage ? "below minimum" : null,
              segments: [{ key: "present", label: "Here", value: d.available - d.unmarked }, { key: "unmarked", label: "Not marked yet", value: d.unmarked }, { key: "absent", label: "Away", value: d.away }] }))} />
        </section>
        {data.leave && <LeaveSection leave={data.leave} />}
        {data.rotation && <RotationSection rotation={data.rotation} />}
        {data.attendance && <AttendanceSection attendance={data.attendance} />}
      </div>
    </>
  );
}

function LeaveSection({ leave }) {
  const r = leave.requests;
  return (
    <section className={styles.card}>
      <h2 className={styles.cardTitle}>Leave</h2>
      <div className={styles.kpis}>
        <Kpi label="On leave today" value={leave.onLeaveToday} />
        <Kpi label="Awaiting HR" value={r.awaiting_hr} />
        <Kpi label="Waiting for employees" value={r.awaiting_employee} />
        <Kpi label="With Upper Management" value={r.with_um} />
        <Kpi label="Employees with leave expiring (30 days)" value={leave.expiringEmployees} />
      </div>
      <StackedBars caption="Employees on leave today, by category" unit="employees" rows={leave.byCategory.map((c) => ({ label: c.category, total: c.employees, segments: [{ key: "leave", label: "Employees", value: c.employees }] }))} />
      <h3 className={styles.meta}>Upcoming approved absence (30 days)</h3>
      {leave.upcoming.length === 0 ? <p className={styles.empty}>None.</p> : (
        <ul className={styles.list}>{leave.upcoming.slice(0, 10).map((u) => <li key={`${u.employeeId}${u.startDate}`} className={styles.item}><span>{u.name} · {u.category}</span><span className={styles.meta}>{formatDate(u.startDate)} – {formatDate(u.endDate)}, back {formatDate(u.returnOn)}</span></li>)}</ul>
      )}
      {leave.returningSoon.length > 0 && <p className={styles.meta}>Expected back soonest: {leave.returningSoon.slice(0, 5).map((x) => `${x.name} (${formatDate(x.returnOn)})`).join(", ")}</p>}
    </section>
  );
}

function RotationSection({ rotation: r }) {
  return (
    <section className={styles.card}>
      <h2 className={styles.cardTitle}>Rotation</h2>
      <div className={styles.kpis}>
        <Kpi label="On rotation today" value={r.onRotationToday} />
        <Kpi label="Rotations starting (30 days)" value={r.upcoming} />
        <Kpi label="Close to next entitlement" value={r.approachingEligibility} />
        <Kpi label="With accumulated days" value={r.withAccumulated} />
        <Kpi label="Days booked ahead" value={r.reservedDays} />
        <Kpi label="Employees with days expiring (30 days)" value={r.expiringEmployees} />
        <Kpi label="Awaiting policy" value={r.awaitingPolicy} />
        <Kpi label="Awaiting opening balance" value={r.awaitingOpening} />
        <Kpi label="Needing reconciliation" value={r.reconciliation} />
      </div>
      {r.accrualPaused > 0 && <p className={styles.warning}>Attendance-based accrual is paused for {r.accrualPaused} employee(s) because Attendance is unavailable.</p>}
      <StackedBars caption="Rotations starting, by week" unit="starts" rows={r.upcomingByWeek.map((w) => ({ label: `Week of ${formatDate(w.weekOf)}`, total: w.starts, segments: [{ key: "rotation", label: "Starting", value: w.starts }] }))} />
      <p className={styles.meta}>"Close to next entitlement" uses each rotation policy’s configured percentage of eligible days remaining in the cycle, as of the last accrual run.</p>
    </section>
  );
}

function AttendanceSection({ attendance: a }) {
  return (
    <section className={styles.card}>
      <h2 className={styles.cardTitle}>Attendance</h2>
      <div className={styles.kpis}>
        <Kpi label="Correction requests waiting" value={a.pendingCorrections} />
        <Kpi label="Draft (not finalized) records today" value={a.drafts} />
        {a.today && <Kpi label={`Today's sheet: ${a.today.state}`} value={a.today.expected} />}
        {a.missing && <Kpi label="Days missing a finalized sheet (14 days)" value={a.missing.length} />}
      </div>
      {!a.missing && <p className={styles.meta}>Choose a site to see daily sheet submission.</p>}
      <TrendColumns caption={`Finalized attendance, ${formatDate(a.periodFrom)} onwards`} points={a.trend.map((t) => ({ label: formatDate(t.date),
        segments: [{ key: "present", label: "Present", value: t.present }, { key: "absent", label: "Absent", value: t.absent }, { key: "leave", label: "Leave", value: t.leave }, { key: "rotation", label: "Rotation", value: t.rotation }, { key: "off_duty", label: "Other", value: t.other }] }))} />
    </section>
  );
}

function PeopleDialog({ filters, label, onClose }) {
  const [rows, setRows] = useState(null);
  const [error, setError] = useState(null);
  useEffect(() => { insightsApi.people(filters).then((r) => setRows(r.data)).catch((e) => setError(e.message)); }, [filters]);
  return (
    <Dialog open onClose={onClose} title={label} labelledBy="drill-title">
      {error && <p className={styles.error}>{error}</p>}
      {!rows && !error && <LoadingState />}
      {rows && (rows.people.length === 0 ? <p className={styles.empty}>Nobody.</p> : (
        <ul className={styles.list}>{rows.people.map((p) => (
          <li key={p.employeeId} className={styles.item}><span>{p.name} <span className={styles.meta}>{p.employeeCode}{p.department ? ` · ${p.department}` : ""}</span></span>
            <span className={styles.meta}>{p.absence ? `${p.absence.category} until ${formatDate(p.absence.endDate)}` : p.draft ? "draft record" : ""}</span></li>
        ))}</ul>
      ))}
      <div className={styles.actions}><Button variant="secondary" onClick={onClose}>Close</Button></div>
    </Dialog>
  );
}

// Contextual Excel downloads with the same filters, from each module's own
// report definitions (shown only when the user may export them).
function Exports({ filters }) {
  const { hasPermission } = useAuth();
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState(null);
  const base = clean({ siteId: filters.siteId, departmentId: filters.departmentId });
  const year = filters.date.slice(0, 4);
  const items = [
    hasPermission("workforce_insights.export") && ["Workforce summary", `/workforce-insights/reports/summary${buildQuery({ ...base, employmentTypeId: filters.employmentTypeId, date: filters.date })}`],
    hasPermission("workforce_insights.export") && ["Department availability", `/workforce-insights/reports/departments${buildQuery({ ...base, date: filters.date })}`],
    hasPermission("attendance.export") && filters.siteId && ["Attendance by department", `/attendance/reports/department${buildQuery({ siteId: filters.siteId, from: `${filters.date.slice(0, 7)}-01`, to: filters.date })}`],
    hasPermission("leave.export") && ["Leave balances", `/leave/reports/balances${buildQuery({ ...base, leaveTypeId: filters.leaveTypeId })}`],
    hasPermission("leave.export") && ["Upcoming approved absence", `/leave/reports/upcoming${buildQuery({ ...base, leaveTypeId: filters.leaveTypeId })}`],
    hasPermission("leave.export") && ["Leave expiring", `/leave/reports/expiring${buildQuery({ ...base, leaveTypeId: filters.leaveTypeId })}`],
    hasPermission("rotation.export") && ["Rotation balances", `/rotation/reports/balances${buildQuery(base)}`],
    hasPermission("rotation.export") && ["Rotation expiring", `/rotation/reports/expiring${buildQuery({ ...base, from: `${year}-01-01` })}`],
  ].filter(Boolean);
  if (!items.length) return null;
  return (
    <details>
      <summary className={styles.meta}>Download Excel</summary>
      <div className={styles.actions}>
        {items.map(([label, path]) => (
          <Button key={label} variant="secondary" loading={busy === label} onClick={async () => {
            setBusy(label); setError(null);
            try { await downloadBlob(await apiClient.getBlob(path), `${label.toLowerCase().replace(/\W+/g, "_")}.xlsx`); } catch (e) { setError(e.message); } finally { setBusy(null); }
          }}>{label}</Button>
        ))}
      </div>
      {error && <p className={styles.error} role="alert">{error}</p>}
    </details>
  );
}
