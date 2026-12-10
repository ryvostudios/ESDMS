import { useEffect, useState } from "react";
import { useAuth } from "../../../core/auth/AuthContext.jsx";
import { Button } from "../../../shared/components/Button.jsx";
import { FormField, Select, Textarea, Input } from "../../../shared/components/FormField.jsx";
import { PageHeader } from "../../../shared/components/PageHeader.jsx";
import { ErrorState, LoadingState } from "../../../shared/components/StatePanel.jsx";
import { attendanceApi } from "../api.js";
import { CorrectionEvidence } from "../components/CorrectionEvidence.jsx";
import { CATEGORY_LABEL, localToday } from "../attendance-format.js";
import styles from "./Attendance.module.css";

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const SHOWN = ["PRESENT", "ABSENT", "LEAVE", "ROTATION", "HALF_DAY", "OFF_DUTY", "PUBLIC_HOLIDAY", "OTHER"];

function shiftMonth(month, delta) {
  const date = new Date(`${month}-01T00:00:00Z`);
  date.setUTCMonth(date.getUTCMonth() + delta);
  return date.toISOString().slice(0, 7);
}

// The employee's own attendance: only their own, finalized records count.
// No balances or entitlements are shown before Phase 4 calculates them.
export function MyAttendancePage() {
  const { hasPermission } = useAuth();
  const [month, setMonth] = useState(localToday().slice(0, 7));
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [selected, setSelected] = useState(null);
  const [statuses, setStatuses] = useState([]);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let active = true;
    attendanceApi.me(month).then((r) => { if (active) { setData(r.data); setError(""); } }).catch((e) => active && setError(e.message));
    return () => { active = false; };
  }, [month, reloadKey]);
  useEffect(() => {
    attendanceApi.statuses().then((r) => setStatuses(r.data.filter((s) => s.is_active))).catch(() => {});
  }, []);

  if (error) return <ErrorState title="Attendance unavailable" message={error} />;
  if (!data) return <LoadingState message="Loading your attendance…" />;

  const byDate = new Map(data.days.map((d) => [d.date, d]));
  const holidayBy = new Map(data.holidays.map((h) => [h.holiday_date, h]));
  const onLeave = (date) => data.plannedLeave.find((l) => l.from <= date && l.to >= date);
  // Built from the month the server answered for, so the grid and its data
  // always agree.
  const shown = data.month;
  const [y, m] = shown.split("-").map(Number);
  const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const offset = (new Date(Date.UTC(y, m - 1, 1)).getUTCDay() + 6) % 7;
  const cells = [...Array(offset).fill(null), ...Array.from({ length: daysInMonth }, (_, i) => `${shown}-${String(i + 1).padStart(2, "0")}`)];
  const today = data.today;
  const pastDays = cells.filter((d) => d && d <= today);
  const unmarked = pastDays.filter((d) => !byDate.get(d)?.status).length;
  const day = selected ? byDate.get(selected) : null;
  const pendingFor = (date) => data.corrections.find((c) => c.attendance_date === date && c.status === "PENDING");

  return (
    <div className={styles.page}>
      <PageHeader title="My Attendance" description="Your recorded attendance. Days are only counted once your attendance lead finalizes them." />
      <div className={styles.controls}>
        <Button variant="secondary" onClick={() => setMonth(shiftMonth(month, -1))}>Previous month</Button>
        <label className={styles.control}>Month
          <Input type="month" value={month} max={today.slice(0, 7)} onChange={(e) => e.target.value && setMonth(e.target.value)} />
        </label>
        <Button variant="secondary" disabled={month >= today.slice(0, 7)} onClick={() => setMonth(shiftMonth(month, 1))}>Next month</Button>
      </div>

      <section className={styles.grid} aria-label="Month summary">
        {SHOWN.filter((cat) => data.summary[cat]).map((cat) => (
          <div key={cat} className={styles.card}><span className={styles.meta}><span className={styles[`dot${cat}`]} aria-hidden="true" /> {CATEGORY_LABEL[cat]}</span><strong>{data.summary[cat]}</strong></div>
        ))}
        <div className={styles.card}><span className={styles.meta}><span className={styles.dotUNMARKED} aria-hidden="true" /> Not recorded / not finalized</span><strong>{unmarked}</strong></div>
      </section>
      {data.leaveInformation === "unavailable" && <p className={styles.notice}>Leave information is unavailable right now.</p>}

      <section className={styles.card} aria-label={`Calendar for ${shown}`}>
        <div className={styles.calendar}>
          {WEEKDAYS.map((w) => <span key={w} className={styles.weekday}>{w}</span>)}
          {cells.map((date, index) => {
            if (!date) return <span key={`blank-${index}`} />;
            const entry = byDate.get(date);
            const category = entry?.status?.category;
            const leave = onLeave(date);
            const holiday = holidayBy.get(date);
            const label = category ? CATEGORY_LABEL[category] : entry && !entry.finalized ? "Pending" : leave ? "Planned leave" : holiday ? holiday.name : "";
            return (
              <button key={date} type="button" disabled={date > today} className={[styles.day, selected === date ? styles.daySelected : ""].join(" ")}
                aria-label={`${date}: ${label || "nothing recorded"}`} onClick={() => setSelected(date)}>
                <span className={styles.dayNum}>{Number(date.slice(8))}</span>
                {category && <span className={styles[`dot${category}`]} aria-hidden="true" />}
                <span className={styles.meta}>{entry?.status?.shortCode ?? (leave ? "PL" : holiday ? "H" : "")}</span>
              </button>
            );
          })}
        </div>
        <ul className={styles.legend} aria-label="Legend">
          {SHOWN.map((cat) => <li key={cat}><span className={styles[`dot${cat}`]} aria-hidden="true" />{CATEGORY_LABEL[cat]}</li>)}
          <li><span className={styles.dotUNMARKED} aria-hidden="true" />Not recorded</li>
          <li>PL = planned leave (not attendance)</li>
        </ul>
      </section>

      {selected && (
        <section className={styles.card} aria-labelledby="day-heading">
          <h2 id="day-heading" style={{ margin: 0, fontSize: "var(--text-lg)" }}>{selected}</h2>
          {day?.status ? (
            <p>Recorded: <strong>{day.status.label}</strong>{day.remarks ? ` — ${day.remarks}` : ""} <span className={styles.meta}>({day.siteName})</span></p>
          ) : day && !day.finalized ? (
            <p>Your attendance for this day hasn't been finalized yet.</p>
          ) : (
            <p>No attendance recorded for this day.</p>
          )}
          {onLeave(selected) && <p className={styles.meta}>Planned leave: {onLeave(selected).leaveTypeName}</p>}
          {holidayBy.get(selected) && <p className={styles.meta}>Public holiday: {holidayBy.get(selected).name}</p>}
          {pendingFor(selected) && <p className={styles.notice}>Correction pending: {pendingFor(selected).requested_status}</p>}
          {day?.status && !pendingFor(selected) && hasPermission("attendance.self.correct") && (
            <CorrectionForm date={selected} current={day.status} statuses={statuses} onDone={() => setReloadKey((k) => k + 1)} />
          )}
        </section>
      )}

      <section className={styles.card} aria-labelledby="corrections-heading">
        <h2 id="corrections-heading" style={{ margin: 0, fontSize: "var(--text-lg)" }}>My correction requests</h2>
        {data.corrections.length === 0 ? <p className={styles.meta}>You haven't asked for any corrections.</p> : (
          <div className={styles.tableWrap}>
            <table className={styles.table}>
              <thead><tr><th>Date</th><th>Recorded</th><th>Requested</th><th>Status</th><th>Reviewer note</th><th /></tr></thead>
              <tbody>
                {data.corrections.map((c) => (
                  <tr key={c.id}>
                    <td>{c.attendance_date}</td><td>{c.current_status ?? "—"}</td><td>{c.requested_status}</td>
                    <td>{c.status.charAt(0) + c.status.slice(1).toLowerCase()}</td><td>{c.review_remarks ?? ""}</td>
                    <td>
                      <CorrectionEvidence requestId={c.id} editable={c.status === "PENDING" && hasPermission("attendance.self.correct")} />
                      {c.status === "PENDING" && hasPermission("attendance.self.correct") && <Button variant="ghost" onClick={async () => {
                        await attendanceApi.withdrawCorrection(c.id);
                        setReloadKey((k) => k + 1);
                      }}>Withdraw</Button>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}

function CorrectionForm({ date, current, statuses, onDone }) {
  const [statusId, setStatusId] = useState("");
  const [explanation, setExplanation] = useState("");
  const [evidence, setEvidence] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <form className={styles.card} onSubmit={async (event) => {
      event.preventDefault();
      setBusy(true);
      setError("");
      try {
        await attendanceApi.requestCorrection({ date, requestedStatusId: statusId, explanation, ...(evidence.trim() ? { evidenceNote: evidence } : {}) });
        onDone();
      } catch (e) {
        setError(e.message);
      } finally {
        setBusy(false);
      }
    }}>
      <strong>Ask for a correction</strong>
      <FormField label="Correct status" htmlFor="correction-status" required>
        <Select id="correction-status" value={statusId} onChange={(e) => setStatusId(e.target.value)}>
          <option value="">Choose…</option>
          {statuses.filter((s) => s.id !== current.id).map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
        </Select>
      </FormField>
      <FormField label="Explanation" htmlFor="correction-explanation" required>
        <Textarea id="correction-explanation" maxLength={1000} value={explanation} onChange={(e) => setExplanation(e.target.value)} />
      </FormField>
      <FormField label="Supporting details (optional)" htmlFor="correction-evidence" hint="Add a reference here. You can upload evidence from the pending request.">
        <Input id="correction-evidence" maxLength={500} value={evidence} onChange={(e) => setEvidence(e.target.value)} />
      </FormField>
      {error && <p className={styles.error} role="alert">{error}</p>}
      <Button type="submit" loading={busy} disabled={!statusId || explanation.trim().length < 3}>Send request</Button>
    </form>
  );
}
