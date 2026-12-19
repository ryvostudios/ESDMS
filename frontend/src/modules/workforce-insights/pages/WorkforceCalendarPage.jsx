import { useCallback, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useAuth } from "../../../core/auth/AuthContext.jsx";
import { Button } from "../../../shared/components/Button.jsx";
import { FormField, Input, Select } from "../../../shared/components/FormField.jsx";
import { ErrorState, LoadingState } from "../../../shared/components/StatePanel.jsx";
import { Legend } from "../../../shared/components/charts/Charts.jsx";
import { TONE } from "../../../shared/components/charts/chart-tones.js";
import { formatDate } from "../../../shared/utilities/datetime.js";
import { insightsApi } from "../api.js";
import { InsightFilters } from "../components/InsightFilters.jsx";
import styles from "../Insights.module.css";

const iso = (d) => d.toISOString().slice(0, 10);
const shift = (date, n) => iso(new Date(Date.parse(`${date}T00:00:00Z`) + n * 86_400_000));
const monthStart = (date) => `${date.slice(0, 7)}-01`;
const monthEnd = (date) => { const [y, m] = date.split("-").map(Number); return iso(new Date(Date.UTC(y, m, 0))); };
const weekStart = (date) => shift(date, -((new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7));
const ATT = { PRESENT: "present", HALF_DAY: "present", ABSENT: "absent", LEAVE: "on_leave", ROTATION: "on_rotation", OFF_DUTY: "off_duty", PUBLIC_HOLIDAY: "off_duty", OTHER: "other" };
const VIEWS = [["month", "Month"], ["week", "Week"], ["departments", "Departments"], ["employee", "Employee timeline"]];

// Workforce availability calendar. Confirmed attendance, approved absence,
// pending requests (only for leave reviewers) and expected availability are
// visually distinct; reasons and documents are never shown here.
export function WorkforceCalendarPage() {
  const { hasPermission } = useAuth();
  const [params, setParams] = useSearchParams();
  const view = params.get("view") ?? "month";
  const anchor = params.get("date") ?? iso(new Date());
  const filters = { siteId: params.get("siteId") ?? undefined, departmentId: params.get("departmentId") ?? undefined, employeeId: params.get("employeeId") ?? undefined };
  const range = view === "week" ? [weekStart(anchor), shift(weekStart(anchor), 6)] : [monthStart(anchor), monthEnd(anchor)];
  const [page, setPage] = useState(1);
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const update = (patch) => { const next = new URLSearchParams(params); for (const [k, v] of Object.entries(patch)) (v ? next.set(k, v) : next.delete(k)); setParams(next, { replace: true }); setPage(1); };
  const query = JSON.stringify({ ...filters, from: range[0], to: range[1], page });
  const [attempt, setAttempt] = useState(0);
  const load = () => setAttempt((n) => n + 1);
  useEffect(() => {
    let live = true;
    insightsApi.calendar(Object.fromEntries(Object.entries(JSON.parse(query)).filter(([, v]) => v)))
      .then((r) => { if (live) { setData(r.data); setError(null); } })
      .catch((e) => live && setError(e.message));
    return () => { live = false; };
  }, [query, attempt]);
  const step = view === "week" ? 7 : null;
  const move = (dir) => update({ date: step ? shift(anchor, dir * step) : monthStart(shift(dir > 0 ? monthEnd(anchor) : monthStart(anchor), dir)) });

  return (
    <div className={styles.page}>
      <div className={styles.header}>
        <div>
          <h1 className={styles.title}>Workforce calendar</h1>
          <p className={styles.subtitle}>{formatDate(range[0])} – {formatDate(range[1])}</p>
        </div>
        <div className={styles.actions}>
          <Button variant="secondary" onClick={() => move(-1)} aria-label="Previous period">Previous</Button>
          <Button variant="secondary" onClick={() => update({ date: undefined })}>Today</Button>
          <Button variant="secondary" onClick={() => move(1)} aria-label="Next period">Next</Button>
        </div>
      </div>
      <div className={styles.tabs} role="tablist" aria-label="Calendar views">
        {VIEWS.map(([k, label]) => <button key={k} type="button" role="tab" aria-selected={view === k} className={[styles.tab, view === k ? styles.tabActive : ""].join(" ")} onClick={() => update({ view: k })}>{label}</button>)}
      </div>
      <InsightFilters value={filters} onChange={(f) => update(f)} fields={["site", "department"]} />
      {view === "employee" && data && (
        <FormField label="Employee" htmlFor="cal-emp">
          <Select id="cal-emp" value={filters.employeeId ?? ""} onChange={(e) => update({ employeeId: e.target.value })}>
            <option value="">Choose an employee</option>{data.employees.map((e) => <option key={e.employeeId} value={e.employeeId}>{e.name}</option>)}
          </Select>
        </FormField>
      )}
      <Legend items={[["present", "Confirmed present"], ["absent", "Confirmed absent"], ["on_leave", "Leave (approved)"], ["on_rotation", "Rotation (approved)"], ["unmarked", "Pending request"], ["off_duty", "Off duty / holiday"]]} />
      {error && <ErrorState message={error} onRetry={load} />}
      {!data && !error && <LoadingState message="Loading the calendar…" />}
      {data && (
        <>
          {!data.sources.leave && <p className={styles.notice}>Leave is unavailable, so approved absence isn't shown.</p>}
          {!data.showsPending && data.sources.leave && <p className={styles.meta}>Pending requests are shown only to leave reviewers.</p>}
          {view === "departments" ? <Staffing data={data} /> : view === "employee" ? <Timeline data={data} employeeId={filters.employeeId} /> : <Grid data={data} />}
          {view !== "departments" && view !== "employee" && data.total > data.pageSize && (
            <div className={styles.actions}>
              <Button variant="secondary" disabled={page === 1} onClick={() => setPage(page - 1)}>Previous employees</Button>
              <span className={styles.meta}>{(page - 1) * data.pageSize + 1}–{Math.min(page * data.pageSize, data.total)} of {data.total}</span>
              <Button variant="secondary" disabled={page * data.pageSize >= data.total} onClick={() => setPage(page + 1)}>More employees</Button>
            </div>
          )}
        </>
      )}
      {hasPermission("workforce_insights.staffing.manage") && <Thresholds siteId={data?.siteId ?? filters.siteId} departments={data?.staffing ?? []} />}
    </div>
  );
}

function dayState(e, d, data) {
  const att = e.attendance?.[d];
  if (att) return { tone: ATT[att], label: `Confirmed ${att.toLowerCase().replace("_", " ")}` };
  const a = e.absences.find((x) => x.startDate <= d && x.endDate >= d);
  if (a) return a.status === "PENDING" ? { cls: styles.pending, label: `Pending ${a.category}` } : { tone: a.kind === "ROTATION" ? "on_rotation" : "on_leave", label: `${a.category} (approved)` };
  if (data.holidays.some((h) => h.date === d)) return { tone: "off_duty", label: "Public holiday" };
  return null;
}

function Grid({ data }) {
  const holidays = new Set(data.holidays.map((h) => h.date));
  return (
    <>
      <div className={[styles.tableWrap, styles.desktopOnly].join(" ")}>
        <table className={styles.cal}>
          <caption className={styles.meta} style={{ textAlign: "left" }}>One row per employee; each cell is a day.</caption>
          <thead><tr><th scope="col">Employee</th>{data.days.map((d) => <th key={d} scope="col" className={holidays.has(d) ? styles.holiday : ""}>{Number(d.slice(8))}</th>)}</tr></thead>
          <tbody>{data.employees.map((e) => (
            <tr key={e.employeeId}><th scope="row">{e.name}</th>{data.days.map((d) => { const s = dayState(e, d, data); return <td key={d} title={s?.label}>{s && <span className={[styles.cell, s.tone ? TONE[s.tone] : s.cls].join(" ")} aria-label={s.label} />}</td>; })}</tr>
          ))}</tbody>
        </table>
      </div>
      <Agenda data={data} className={styles.mobileOnly} />
    </>
  );
}

// Phone view: the same information as a list of days with who's away.
function Agenda({ data, className }) {
  const byDay = useMemo(() => data.days.map((d) => ({ d, away: data.employees.flatMap((e) => { const a = e.absences.find((x) => x.startDate <= d && x.endDate >= d); return a ? [{ e, a }] : []; }),
    holiday: data.holidays.find((h) => h.date === d) })).filter((x) => x.away.length || x.holiday), [data]);
  return (
    <ul className={[styles.agenda, className].join(" ")}>
      {byDay.length === 0 && <li className={styles.empty}>Nobody is away in this period.</li>}
      {byDay.map(({ d, away, holiday }) => (
        <li key={d} className={styles.agendaDay}><h3>{formatDate(d)}{holiday ? ` · ${holiday.name}` : ""}</h3>
          <ul className={styles.list}>{away.map(({ e, a }) => <li key={e.employeeId} className={styles.item}><span>{e.name}</span><span className={styles.meta}>{a.category}{a.status === "PENDING" ? " (pending)" : ""}, back {formatDate(a.returnOn)}</span></li>)}</ul>
        </li>
      ))}
    </ul>
  );
}

function Staffing({ data }) {
  return (
    <section className={styles.card}>
      <h2 className={styles.cardTitle}>Availability by department</h2>
      <p className={styles.meta}>Available = headcount minus approved absence. A red outline means below the advisory minimum (a warning, not a rule).</p>
      <div className={styles.tableWrap}>
        <table className={styles.cal}>
          <thead><tr><th scope="col">Department</th>{data.days.map((d) => <th key={d} scope="col">{Number(d.slice(8))}</th>)}</tr></thead>
          <tbody>{data.staffing.map((s) => (
            <tr key={s.department}><th scope="row">{s.department} <span className={styles.meta}>({s.headcount}{s.minimum ? `, min ${s.minimum}` : ""})</span></th>
              {s.days.map((x) => <td key={x.date} className={x.short ? styles.short : ""} title={`${x.available} available, ${x.away} away`}>{x.available}</td>)}</tr>
          ))}</tbody>
        </table>
      </div>
    </section>
  );
}

function Timeline({ data, employeeId }) {
  const e = data.employees.find((x) => x.employeeId === employeeId);
  if (!e) return <p className={styles.empty}>Choose an employee to see their timeline for this period.</p>;
  const facts = Object.entries(e.attendance ?? {}).sort();
  return (
    <section className={styles.card}>
      <h2 className={styles.cardTitle}>{e.name}</h2>
      {e.absences.length === 0 ? <p className={styles.empty}>No approved or pending absence in this period.</p> : (
        <ul className={styles.list}>{e.absences.map((a) => <li key={a.startDate + a.status} className={styles.item}><span>{a.category} {a.status === "PENDING" ? "(pending)" : "(approved)"}</span><span className={styles.meta}>{formatDate(a.startDate)} – {formatDate(a.endDate)}, back {formatDate(a.returnOn)}</span></li>)}</ul>
      )}
      {data.showsAttendance && <p className={styles.meta}>Finalized attendance: {facts.length ? facts.map(([d, c]) => `${formatDate(d)} ${c.toLowerCase().replace("_", " ")}`).join(" · ") : "none in this period"}</p>}
    </section>
  );
}

function Thresholds({ siteId, departments }) {
  const [rows, setRows] = useState(null);
  const [dept, setDept] = useState("");
  const [min, setMin] = useState("");
  const [message, setMessage] = useState(null);
  const load = useCallback(() => insightsApi.thresholds(siteId ? { siteId } : {}).then((r) => setRows(r.data)).catch((e) => setMessage({ error: e.message })), [siteId]);
  useEffect(() => {
    load();
  }, [load]);
  const save = async (departmentId, value) => {
    setMessage(null);
    try { await insightsApi.setThreshold({ siteId, departmentId: departmentId || null, minAvailable: value === null ? null : Number(value) }); setMin(""); await load(); setMessage({ ok: "Saved." }); } catch (e) { setMessage({ error: e.message }); }
  };
  return (
    <section className={styles.card}>
      <h2 className={styles.cardTitle}>Advisory staffing minimums</h2>
      <p className={styles.meta}>Reviewers are warned when approving a request would drop availability below these numbers. Nothing is blocked. No company figure is set by default.</p>
      {!siteId ? <p className={styles.notice}>Choose a site to set minimums.</p> : (
        <>
          <ul className={styles.list}>{(rows ?? []).map((t) => <li key={t.id} className={styles.item}><span>{t.department_name ?? "Whole site"}: at least {t.min_available} available</span><Button variant="secondary" onClick={() => save(t.department_id, null)}>Remove</Button></li>)}</ul>
          <div className={styles.filters}>
            <FormField label="Applies to" htmlFor="th-dept"><Select id="th-dept" value={dept} onChange={(e) => setDept(e.target.value)}><option value="">Whole site</option>{departments.filter((d) => d.departmentId).map((d) => <option key={d.departmentId} value={d.departmentId}>{d.department}</option>)}</Select></FormField>
            <FormField label="Minimum available" htmlFor="th-min"><Input id="th-min" type="number" min="1" value={min} onChange={(e) => setMin(e.target.value)} /></FormField>
            <Button disabled={!(Number(min) >= 1)} onClick={() => save(dept, min)}>Save minimum</Button>
          </div>
        </>
      )}
      {message?.ok && <p className={styles.notice} role="status">{message.ok}</p>}
      {message?.error && <p className={styles.error} role="alert">{message.error}</p>}
    </section>
  );
}
