import { useEffect, useState } from "react";
import { useAuth } from "../../../core/auth/AuthContext.jsx";
import { Button } from "../../../shared/components/Button.jsx";
import { FormField, Input, Select } from "../../../shared/components/FormField.jsx";
import { SearchField } from "../../../shared/components/SearchField.jsx";
import { ErrorState, LoadingState } from "../../../shared/components/StatePanel.jsx";
import { attendanceApi } from "../api.js";
import { CATEGORY_LABEL, localToday } from "../attendance-format.js";
import { AttendanceTabs } from "../components/AttendanceTabs.jsx";
import styles from "./Attendance.module.css";

// HR business configuration for attendance. Module availability is IT's
// (Module Management); everything here is company policy, and nothing is
// pre-set as official policy (docs/v2/OPEN_DECISIONS.md P-07, P-08, P-13).
export function AttendanceSettingsPage() {
  const { hasPermission } = useAuth();
  return (
    <div className={styles.page}>
      <AttendanceTabs />
      {hasPermission("attendance.policy.manage") && <PolicySection />}
      {hasPermission("attendance.eligibility.manage") && <EligibilitySection />}
      {hasPermission("attendance.policy.manage") && <StatusSection />}
      {hasPermission("attendance.policy.manage") && <HolidaySection />}
    </div>
  );
}

function useLoad(load, deps) {
  const [state, setState] = useState({ data: null, error: "" });
  const [key, setKey] = useState(0);
  useEffect(() => {
    let active = true;
    load().then((r) => active && setState({ data: r.data, error: "" })).catch((e) => active && setState({ data: null, error: e.message }));
    return () => { active = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, key]);
  return [state, () => setKey((k) => k + 1)];
}

function PolicySection() {
  const { user } = useAuth();
  const [{ data, error }, reload] = useLoad(() => attendanceApi.policy(user.siteId), []);
  const [form, setForm] = useState(null);
  const [message, setMessage] = useState("");
  if (error) return <ErrorState message={error} />;
  if (!data) return <LoadingState />;
  const value = form ?? { halfDayEnabled: data.halfDayEnabled, correctionWindowDays: data.correctionWindowDays, notifyOnFinalize: data.notifyOnFinalize, notifyMissingSubmission: data.notifyMissingSubmission };
  return (
    <section className={styles.card} aria-labelledby="policy-heading">
      <h2 id="policy-heading" style={{ margin: 0, fontSize: "var(--text-lg)" }}>Attendance policy for your site</h2>
      <p className={styles.meta}>Applies from {data.source === "site" ? "this site's own policy" : "the company default"}. Unset values aren't company policy until you choose them.</p>
      <label className={styles.control}><span><input type="checkbox" checked={value.halfDayEnabled} onChange={(e) => setForm({ ...value, halfDayEnabled: e.target.checked })} /> Allow half-day marking</span></label>
      <FormField label="Correction window (days)" htmlFor="policy-window" hint="Leave empty for no time limit. Every change to finalized attendance is still recorded with a reason.">
        <Input id="policy-window" type="number" min={0} max={366} value={value.correctionWindowDays ?? ""} onChange={(e) => setForm({ ...value, correctionWindowDays: e.target.value === "" ? null : Number(e.target.value) })} />
      </FormField>
      <label className={styles.control}><span><input type="checkbox" checked={value.notifyOnFinalize} onChange={(e) => setForm({ ...value, notifyOnFinalize: e.target.checked })} /> Notify attendance reviewers when a day is finalized</span></label>
      <label className={styles.control}><span><input type="checkbox" checked={value.notifyMissingSubmission} onChange={(e) => setForm({ ...value, notifyMissingSubmission: e.target.checked })} /> Remind attendance staff about missing daily sheets</span></label>
      {message && <p className={styles.notice} role="status">{message}</p>}
      <Button disabled={!form} onClick={async () => {
        try { await attendanceApi.updatePolicy({ siteId: user.siteId, ...value }); setForm(null); setMessage("Policy saved."); reload(); } catch (e) { setMessage(e.message); }
      }}>Save policy</Button>
    </section>
  );
}

function EligibilitySection() {
  const [{ data, error }, reload] = useLoad(() => attendanceApi.eligibility(), []);
  const [selected, setSelected] = useState(new Set());
  const [query, setQuery] = useState("");
  const [from, setFrom] = useState(localToday());
  const [reason, setReason] = useState("");
  const [message, setMessage] = useState("");
  if (error) return <ErrorState message={error} />;
  if (!data) return <LoadingState />;
  const shown = data.filter((e) => `${e.full_legal_name} ${e.employee_code} ${e.department_name ?? ""}`.toLowerCase().includes(query.toLowerCase()));
  const toggle = (id) => setSelected((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const run = async (fn, text) => {
    setMessage("");
    try { const r = await fn(); setMessage(text(r.data)); setSelected(new Set()); reload(); } catch (e) { setMessage(e.message); }
  };
  return (
    <section className={styles.card} aria-labelledby="elig-heading">
      <h2 id="elig-heading" style={{ margin: 0, fontSize: "var(--text-lg)" }}>Who takes part in on-site attendance</h2>
      <p className={styles.meta}>Nobody is included automatically. Choose employees, a start date and a reason.</p>
      <SearchField value={query} onChange={setQuery} placeholder="Search employees" ariaLabel="Search employees" />
      <div className={styles.tableWrap}>
        <table className={styles.table}>
          <thead><tr><th><span className={styles.srOnly}>Select</span></th><th>Employee</th><th>Department</th><th>On attendance</th></tr></thead>
          <tbody>
            {shown.map((e) => {
              const active = e.effective_from && (!e.effective_to || e.effective_to >= localToday());
              return (
                <tr key={e.id}>
                  <td><input type="checkbox" aria-label={`Select ${e.full_legal_name}`} checked={selected.has(e.id)} onChange={() => toggle(e.id)} /></td>
                  <td>{e.full_legal_name} <span className={styles.meta}>{e.employee_code}</span></td>
                  <td>{e.department_name ?? "—"}</td>
                  <td>{active ? `Yes, since ${e.effective_from}${e.effective_to ? ` until ${e.effective_to}` : ""}` : e.effective_to ? `Ended ${e.effective_to}` : "No"}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className={styles.filters}>
        <FormField label="Effective date" htmlFor="elig-date"><Input id="elig-date" type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></FormField>
        <FormField label="Reason" htmlFor="elig-reason" required><Input id="elig-reason" maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} /></FormField>
      </div>
      {message && <p className={styles.notice} role="status">{message}</p>}
      <div className={styles.statusButtons}>
        <Button disabled={!selected.size || reason.trim().length < 3} onClick={() => run(() => attendanceApi.enroll({ employeeIds: [...selected], effectiveFrom: from, reason }), (d) => `${d.enrolled} enrolled${d.alreadyEnrolled ? `, ${d.alreadyEnrolled} already on attendance` : ""}.`)}>Add {selected.size || ""} to attendance</Button>
        <Button variant="secondary" disabled={!selected.size || reason.trim().length < 3} onClick={() => run(() => attendanceApi.endEligibility({ employeeIds: [...selected], effectiveTo: from, reason }), (d) => `${d.ended} removed from attendance from ${from}.`)}>Remove from attendance</Button>
      </div>
    </section>
  );
}

function StatusSection() {
  const [{ data, error }, reload] = useLoad(() => attendanceApi.statuses(), []);
  const [form, setForm] = useState({ code: "", label: "", category: "OTHER", credit: 0, shortCode: "" });
  const [message, setMessage] = useState("");
  if (error) return <ErrorState message={error} />;
  if (!data) return <LoadingState />;
  const save = async (fn, text) => { setMessage(""); try { await fn(); setMessage(text); reload(); } catch (e) { setMessage(e.message); } };
  return (
    <section className={styles.card} aria-labelledby="status-heading">
      <h2 id="status-heading" style={{ margin: 0, fontSize: "var(--text-lg)" }}>Attendance statuses</h2>
      <p className={styles.meta}>Every status belongs to a fixed category, which reports and later entitlement rules use. Credit is the share of a working day it represents; how it counts toward rotation is decided in Phase 4 policy.</p>
      <div className={styles.tableWrap}>
        <table className={styles.table}>
          <thead><tr><th>Status</th><th>Code</th><th>Category</th><th>Credit</th><th>State</th><th /></tr></thead>
          <tbody>
            {data.map((s) => (
              <tr key={s.id}>
                <td>{s.label}{s.leave_type_name ? ` (${s.leave_type_name})` : ""}</td><td>{s.short_code}</td><td>{CATEGORY_LABEL[s.category]}</td><td>{s.credit}</td>
                <td>{s.is_core ? "Core" : s.is_active ? "Active" : "Archived"}</td>
                <td>{!s.is_core && <Button variant="ghost" onClick={() => save(() => attendanceApi.updateStatus(s.id, { label: s.label, credit: s.credit, shortCode: s.short_code, sortOrder: s.sort_order, isActive: !s.is_active }), s.is_active ? "Status archived. Past records keep it." : "Status restored.")}>{s.is_active ? "Archive" : "Restore"}</Button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className={styles.filters}>
        <FormField label="Name" htmlFor="st-label"><Input id="st-label" value={form.label} maxLength={80} onChange={(e) => setForm({ ...form, label: e.target.value })} /></FormField>
        <FormField label="Code" htmlFor="st-code" hint="Stable ID, e.g. TRAINING"><Input id="st-code" value={form.code} maxLength={40} onChange={(e) => setForm({ ...form, code: e.target.value.toUpperCase() })} /></FormField>
        <FormField label="Short code" htmlFor="st-short"><Input id="st-short" value={form.shortCode} maxLength={4} onChange={(e) => setForm({ ...form, shortCode: e.target.value.toUpperCase() })} /></FormField>
        <FormField label="Category" htmlFor="st-cat"><Select id="st-cat" value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })}>{["PRESENT", "ABSENT", "LEAVE", "ROTATION", "OFF_DUTY", "PUBLIC_HOLIDAY", "OTHER"].map((c) => <option key={c} value={c}>{CATEGORY_LABEL[c]}</option>)}</Select></FormField>
        <FormField label="Credit (0–1)" htmlFor="st-credit"><Input id="st-credit" type="number" min={0} max={1} step={0.25} value={form.credit} onChange={(e) => setForm({ ...form, credit: Number(e.target.value) })} /></FormField>
      </div>
      {message && <p className={styles.notice} role="status">{message}</p>}
      <Button disabled={form.label.trim().length < 2 || !form.code || !form.shortCode} onClick={() => save(() => attendanceApi.createStatus(form), "Status added.")}>Add status</Button>
    </section>
  );
}

function HolidaySection() {
  const { user } = useAuth();
  const [year, setYear] = useState(Number(localToday().slice(0, 4)));
  const [{ data, error }, reload] = useLoad(() => attendanceApi.holidays(year), [year]);
  const [form, setForm] = useState({ holidayDate: "", name: "" });
  const [message, setMessage] = useState("");
  if (error) return <ErrorState message={error} />;
  if (!data) return <LoadingState />;
  return (
    <section className={styles.card} aria-labelledby="hol-heading">
      <h2 id="hol-heading" style={{ margin: 0, fontSize: "var(--text-lg)" }}>Public holidays</h2>
      <label className={styles.control}>Year<Input type="number" min={2000} max={2100} value={year} onChange={(e) => setYear(Number(e.target.value))} /></label>
      {data.length === 0 ? <p className={styles.meta}>No holidays recorded for {year}.</p> : (
        <ul className={styles.reviewList}>{data.map((h) => <li key={h.id}>{h.holiday_date} — {h.name} {h.site_name ? `(${h.site_name})` : "(all sites)"} <Button variant="ghost" onClick={async () => { await attendanceApi.removeHoliday(h.id); reload(); }}>Remove</Button></li>)}</ul>
      )}
      <div className={styles.filters}>
        <FormField label="Date" htmlFor="hol-date"><Input id="hol-date" type="date" value={form.holidayDate} onChange={(e) => setForm({ ...form, holidayDate: e.target.value })} /></FormField>
        <FormField label="Name" htmlFor="hol-name"><Input id="hol-name" maxLength={120} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></FormField>
      </div>
      {message && <p className={styles.notice} role="status">{message}</p>}
      <Button disabled={!form.holidayDate || form.name.trim().length < 2} onClick={async () => {
        setMessage("");
        try { await attendanceApi.addHoliday({ ...form, siteId: user.siteId }); setForm({ holidayDate: "", name: "" }); reload(); } catch (e) { setMessage(e.message); }
      }}>Add holiday for your site</Button>
    </section>
  );
}
