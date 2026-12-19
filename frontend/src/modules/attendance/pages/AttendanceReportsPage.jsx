import { useEffect, useState } from "react";
import { useAuth } from "../../../core/auth/AuthContext.jsx";
import { Button } from "../../../shared/components/Button.jsx";
import { FormField, Input, Select } from "../../../shared/components/FormField.jsx";
import { downloadBlob } from "../../../shared/utilities/download.js";
import { attendanceApi } from "../api.js";
import { localToday } from "../attendance-format.js";
import { AttendanceTabs } from "../components/AttendanceTabs.jsx";
import styles from "./Attendance.module.css";

const REPORTS = [
  { key: "daily", label: "Daily attendance", single: true },
  { key: "monthly-register", label: "Monthly attendance register", month: true },
  { key: "annual-summary", label: "Annual attendance summary", year: true },
  { key: "employee", label: "Employee attendance", employee: true },
  { key: "department", label: "Department attendance" },
  { key: "corrections", label: "Correction history" },
  { key: "missing", label: "Missing submissions" },
];

function monthBounds(month) {
  const last = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0)).getUTCDate();
  return { from: `${month}-01`, to: `${month}-${String(last).padStart(2, "0")}` };
}

// Excel exports. The server applies the same permission and site/department
// scope as the screens; this page only collects the parameters.
export function AttendanceReportsPage() {
  const { user } = useAuth();
  const today = localToday();
  const [sites, setSites] = useState([]);
  const [siteId, setSiteId] = useState(user.siteId);
  const [key, setKey] = useState("monthly-register");
  const [month, setMonth] = useState(today.slice(0, 7));
  const [year, setYear] = useState(today.slice(0, 4));
  const [from, setFrom] = useState(`${today.slice(0, 7)}-01`);
  const [to, setTo] = useState(today);
  const [employees, setEmployees] = useState([]);
  const [employeeId, setEmployeeId] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const report = REPORTS.find((r) => r.key === key);

  useEffect(() => { attendanceApi.sites().then((r) => setSites(r.data)).catch(() => {}); }, []);
  useEffect(() => {
    if (!report.employee) return;
    attendanceApi.sheet(siteId, to).then((r) => setEmployees(r.data.rows)).catch(() => setEmployees([]));
  }, [report.employee, siteId, to]);

  function period() {
    if (report.single) return { from: to, to };
    if (report.month) return monthBounds(month);
    if (report.year) return { from: `${year}-01-01`, to: `${year}-12-31` };
    return { from, to };
  }

  async function download() {
    setBusy(true);
    setMessage("");
    try {
      const blob = await attendanceApi.report(key, { siteId, ...period(), ...(report.employee ? { employeeId } : {}) });
      await downloadBlob(blob, `attendance_${key}.xlsx`);
    } catch (e) {
      setMessage(e.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={styles.page}>
      <AttendanceTabs />
      <section className={styles.card} aria-labelledby="reports-heading">
        <h2 id="reports-heading" style={{ margin: 0, fontSize: "var(--text-lg)" }}>Excel reports</h2>
        <p className={styles.meta}>Reports include finalized attendance only, with a summary and a status legend. Exports are recorded in the audit log.</p>
        <div className={styles.filters}>
          <FormField label="Report" htmlFor="report-key"><Select id="report-key" value={key} onChange={(e) => setKey(e.target.value)}>{REPORTS.map((r) => <option key={r.key} value={r.key}>{r.label}</option>)}</Select></FormField>
          {sites.length > 1 && <FormField label="Site" htmlFor="report-site"><Select id="report-site" value={siteId} onChange={(e) => setSiteId(e.target.value)}>{sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select></FormField>}
          {report.single && <FormField label="Date" htmlFor="report-date"><Input id="report-date" type="date" max={today} value={to} onChange={(e) => setTo(e.target.value)} /></FormField>}
          {report.month && <FormField label="Month" htmlFor="report-month"><Input id="report-month" type="month" value={month} onChange={(e) => setMonth(e.target.value)} /></FormField>}
          {report.year && <FormField label="Year" htmlFor="report-year"><Input id="report-year" type="number" min={2000} max={2100} value={year} onChange={(e) => setYear(e.target.value)} /></FormField>}
          {!report.single && !report.month && !report.year && (
            <>
              <FormField label="From" htmlFor="report-from"><Input id="report-from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></FormField>
              <FormField label="To" htmlFor="report-to"><Input id="report-to" type="date" value={to} onChange={(e) => setTo(e.target.value)} /></FormField>
            </>
          )}
          {report.employee && (
            <FormField label="Employee" htmlFor="report-employee">
              <Select id="report-employee" value={employeeId} onChange={(e) => setEmployeeId(e.target.value)}>
                <option value="">Choose…</option>{employees.map((e) => <option key={e.employeeId} value={e.employeeId}>{e.name} · {e.employeeCode}</option>)}
              </Select>
            </FormField>
          )}
        </div>
        {message && <p className={styles.error} role="alert">{message}</p>}
        <Button loading={busy} disabled={report.employee && !employeeId} onClick={download}>Download Excel</Button>
      </section>
    </div>
  );
}
