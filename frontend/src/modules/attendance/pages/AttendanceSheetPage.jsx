import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useAuth } from "../../../core/auth/AuthContext.jsx";
import { API_BASE_URL } from "../../../core/config/env.js";
import { Button } from "../../../shared/components/Button.jsx";
import { Dialog } from "../../../shared/components/Dialog.jsx";
import { ConfirmActionDialog } from "../../../shared/components/ConfirmActionDialog.jsx";
import { ReasonActionDialog } from "../../../shared/components/ReasonActionDialog.jsx";
import { Input, Select } from "../../../shared/components/FormField.jsx";
import { Pagination } from "../../../shared/components/Pagination.jsx";
import { SearchField } from "../../../shared/components/SearchField.jsx";
import { ErrorState, LoadingState } from "../../../shared/components/StatePanel.jsx";
import { saveDraftEntries } from "../draft-save.js";
import { attendanceApi } from "../api.js";
import { CATEGORY_LABEL, CATEGORY_ORDER, FLAG_LABEL, initials, localToday } from "../attendance-format.js";
import { AttendanceTabs } from "../components/AttendanceTabs.jsx";
import styles from "./Attendance.module.css";

const PAGE_SIZE = 40;

// Daily attendance checklist for one site and date. Changes stay local until
// "Save draft"; filters and pages never discard them. Nothing is marked
// automatically: "Mark remaining present" is an explicit action.
export function AttendanceSheetPage() {
  const { user, hasPermission } = useAuth();
  const [sites, setSites] = useState([]);
  const [siteId, setSiteId] = useState(user.siteId);
  const [params] = useSearchParams();
  // A link may open a specific day (Action Center, missing-sheet notice);
  // anything malformed or in the future falls back to today.
  const [date, setDate] = useState(() => {
    const asked = params.get("date");
    return asked && /^\d{4}-\d{2}-\d{2}$/.test(asked) && asked <= localToday() ? asked : localToday();
  });
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [changes, setChanges] = useState({});
  const [query, setQuery] = useState("");
  const [department, setDepartment] = useState("");
  const [category, setCategory] = useState("");
  const [page, setPage] = useState(1);
  const [message, setMessage] = useState(null);
  const [saving, setSaving] = useState(false);
  const saveInFlight = useRef(false);
  const [reviewing, setReviewing] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  // In-app confirmations (never the browser's blocking window.confirm).
  const [confirmAction, setConfirmAction] = useState(null);
  const [reopenOpen, setReopenOpen] = useState(false);
  const unsaved = Object.keys(changes).length;

  useEffect(() => {
    attendanceApi.sites().then((r) => setSites(r.data)).catch(() => setSites([]));
  }, []);

  useEffect(() => {
    let active = true;
    attendanceApi.sheet(siteId, date)
      .then((r) => { if (active) { setData(r.data); setError(""); } })
      .catch((e) => { if (active) setError(e.message); });
    return () => { active = false; };
  }, [siteId, date, reloadKey]);

  // Unsaved work survives filtering, but not leaving the page silently.
  useEffect(() => {
    if (!unsaved) return undefined;
    const warn = (event) => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [unsaved]);

  const statusById = useMemo(() => new Map((data?.allStatuses ?? []).map((s) => [s.id, s])), [data]);
  const effective = useCallback((row) => {
    const change = changes[row.employeeId];
    const statusId = change ? change.statusId : row.record?.statusId ?? null;
    return {
      statusId,
      remarks: change ? change.remarks : row.record?.remarks ?? "",
      category: statusId ? statusById.get(statusId)?.category ?? "OTHER" : "UNMARKED",
    };
  }, [changes, statusById]);

  if (error) return <><AttendanceTabs /><ErrorState title="Attendance unavailable" message={error} /></>;
  if (!data) return <><AttendanceTabs /><LoadingState message="Loading attendance…" /></>;

  const finalized = data.session?.status === "FINALIZED";
  const canEdit = data.permissions.mark && !finalized;
  const counts = {};
  for (const row of data.rows) {
    const cat = effective(row).category;
    counts[cat] = (counts[cat] ?? 0) + 1;
  }
  const unmarked = counts.UNMARKED ?? 0;
  const done = data.rows.length - unmarked;
  const departments = [...new Set(data.rows.map((r) => r.departmentName).filter(Boolean))].sort();
  const filtered = data.rows.filter((row) => {
    const needle = query.trim().toLowerCase();
    if (needle && !`${row.name} ${row.employeeCode}`.toLowerCase().includes(needle)) return false;
    if (department && row.departmentName !== department) return false;
    if (category && effective(row).category !== category) return false;
    return true;
  });
  const pageRows = filtered.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  const quick = data.statuses.filter((s) => s.category !== "OTHER").slice(0, 7);
  const others = data.statuses.filter((s) => !quick.includes(s));

  function setStatus(row, statusId) {
    setChanges((previous) => {
      const next = { ...previous };
      const current = row.record?.statusId ?? null;
      const remarks = previous[row.employeeId]?.remarks ?? row.record?.remarks ?? "";
      if (statusId === current && remarks === (row.record?.remarks ?? "")) delete next[row.employeeId];
      else next[row.employeeId] = { statusId, remarks };
      return next;
    });
  }
  function setRemarks(row, remarks) {
    setChanges((previous) => ({ ...previous, [row.employeeId]: { statusId: effective(row).statusId, remarks } }));
  }
  function markRemainingPresent() {
    const present = data.statuses.find((s) => s.code === "PRESENT");
    if (!present) return;
    const targets = data.rows.filter((row) => effective(row).category === "UNMARKED" && !row.flags.includes("NOT_EXPECTED_ON_THIS_SHEET"));
    if (!targets.length) return;
    setConfirmAction({
      title: "Mark remaining present",
      message: `Mark ${targets.length} unmarked employee(s) as Present? You can still change any of them before saving.`,
      confirmLabel: `Mark ${targets.length} present`,
      run: () => setChanges((previous) => {
        const next = { ...previous };
        for (const row of targets) next[row.employeeId] = { statusId: present.id, remarks: previous[row.employeeId]?.remarks ?? "" };
        return next;
      }),
    });
  }
  // Switching site/date with unsaved changes asks first.
  function guarded(apply) {
    if (saving) return;
    if (!unsaved) return apply();
    setConfirmAction({ title: "Discard unsaved changes?", message: `You have ${unsaved} unsaved change(s) on this sheet.`, confirmLabel: "Discard changes", variant: "danger", run: () => { setChanges({}); apply(); } });
  }

  async function saveDraft() {
    if (saveInFlight.current) return false;
    saveInFlight.current = true;
    setSaving(true);
    setMessage(null);
    let acknowledged = 0;
    const snapshot = changes;
    try {
      const entries = Object.entries(snapshot).map(([employeeId, change]) => ({ employeeId, statusId: change.statusId, remarks: change.remarks?.trim() || null }));
      await saveDraftEntries({ siteId, date, baseRevision: data.session?.revision ?? 0, entries }, (batch, saved) => {
        acknowledged += batch.length;
        const persisted = new Map(batch.map(entry => [entry.employeeId, entry]));
        setChanges(current => Object.fromEntries(Object.entries(current).filter(([id, change]) => !persisted.has(id) || change !== snapshot[id])));
        setData(previous => previous?.siteId === siteId && previous?.date === date ? {
          ...previous, session: { ...previous.session, id: saved.sessionId, status: "DRAFT", revision: saved.revision },
          rows: previous.rows.map(row => persisted.has(row.employeeId) ? { ...row, record: { ...row.record, statusId: persisted.get(row.employeeId).statusId, remarks: persisted.get(row.employeeId).remarks } } : row),
        } : previous);
      });
      setMessage({ tone: "success", text: "Draft saved." });
      setReloadKey((k) => k + 1);
      return true;
    } catch (e) {
      // Changes are kept: retrying is safe (the server accepts an identical replay).
      const detail = e.status ? e.message : "Couldn't reach the server. Your changes are kept — try again.";
      setMessage({ tone: "error", text: acknowledged ? `${acknowledged} change(s) saved. Remaining changes are kept. ${detail}` : detail });
      if (acknowledged) setReloadKey(k => k + 1);
      return false;
    } finally {
      saveInFlight.current = false;
      setSaving(false);
    }
  }

  return (
    <div className={styles.page}>
      <AttendanceTabs />
      <div className={styles.controls}>
        {sites.length > 1 && (
          <label className={styles.control}>Site
            <Select value={siteId} disabled={saving} onChange={(e) => { const value = e.target.value; guarded(() => setSiteId(value)); }}>
              {sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </Select>
          </label>
        )}
        <label className={styles.control}>Date
          <Input type="date" value={date} disabled={saving} max={localToday()} onChange={(e) => { const value = e.target.value; guarded(() => { setPage(1); setDate(value); }); }} />
        </label>
      </div>

      <section className={styles.summary} aria-label="Attendance summary">
        <div className={styles.progressHead}>
          <strong>{done} of {data.rows.length} marked</strong>
          <span className={finalized ? styles.badgeDone : styles.badgeDraft}>{finalized ? "Finalized" : data.session ? "Draft" : "Not started"}</span>
        </div>
        <div className={styles.progress} role="progressbar" aria-valuemin={0} aria-valuemax={data.rows.length} aria-valuenow={done} aria-label="Marking progress">
          <span style={{ width: `${data.rows.length ? (done / data.rows.length) * 100 : 0}%` }} />
        </div>
        <ul className={styles.counts}>
          {CATEGORY_ORDER.filter((cat) => counts[cat]).map((cat) => (
            <li key={cat}><button type="button" className={category === cat ? styles.countActive : ""} onClick={() => { setPage(1); setCategory(category === cat ? "" : cat); }}>
              <span className={styles[`dot${cat}`]} aria-hidden="true" />{CATEGORY_LABEL[cat]} <strong>{counts[cat]}</strong></button></li>
          ))}
        </ul>
      </section>

      {data.holiday && <p className={styles.notice} role="status">Public holiday: {data.holiday.name}</p>}
      {data.leaveInformation === "unavailable" && <p className={styles.notice} role="status">Leave information is unavailable while the Leave module is turned off.</p>}
      {finalized && <p className={styles.notice} role="status">This day is finalized. Changes now go through corrections{data.locked ? " — and this date is outside the correction window" : ""}.
        {hasPermission("attendance.reopen") && <>{" "}<Button variant="secondary" onClick={() => setReopenOpen(true)}>Reopen day</Button></>}</p>}
      <ReasonActionDialog
        open={reopenOpen}
        onClose={() => setReopenOpen(false)}
        title="Reopen this day?"
        message="The day returns to draft so it can be corrected, then it must be finalized again. Until then it does not count toward rotation or reports. The reason and your name are recorded."
        confirmLabel="Reopen day"
        minLength={5}
        onConfirm={async (reason) => {
          await attendanceApi.reopen({ siteId, date, revision: data.session.revision, reason });
          setReopenOpen(false);
          setMessage({ tone: "success", text: "Day reopened. Correct it, then review and finalize again." });
          setReloadKey((k) => k + 1);
        }}
      />
      {!data.rows.length && <p className={styles.empty}>Nobody is enrolled in on-site attendance at this site on this date. HR enrolls employees in Attendance settings.</p>}
      {message && <p className={message.tone === "error" ? styles.error : styles.success} role={message.tone === "error" ? "alert" : "status"}>{message.text}</p>}

      {data.rows.length > 0 && (
        <>
          <div className={styles.filters}>
            <SearchField value={query} onChange={(v) => { setPage(1); setQuery(v); }} placeholder="Search name or employee ID" ariaLabel="Search employees" />
            <Select aria-label="Department" value={department} onChange={(e) => { setPage(1); setDepartment(e.target.value); }}>
              <option value="">All departments</option>
              {departments.map((d) => <option key={d} value={d}>{d}</option>)}
            </Select>
            {canEdit && <Button variant="secondary" onClick={markRemainingPresent} disabled={!unmarked || saving}>Mark remaining present</Button>}
          </div>

          <ul className={styles.roster}>
            {pageRows.map((row) => {
              const current = effective(row);
              return (
                <li key={row.employeeId} className={[styles.row, changes[row.employeeId] ? styles.rowChanged : "", current.category === "UNMARKED" ? styles.rowUnmarked : ""].join(" ")}>
                  <div className={styles.person}>
                    {row.hasPhoto && hasPermission("employees.view")
                      ? <img className={styles.avatar} src={`${API_BASE_URL}/employees/${row.employeeId}/profile/photo`} alt="" loading="lazy" />
                      : <span className={styles.avatar} aria-hidden="true">{initials(row.name)}</span>}
                    <div>
                      <div className={styles.name}>{row.name}</div>
                      <div className={styles.meta}>{row.employeeCode}{row.departmentName ? ` · ${row.departmentName}` : ""}{row.positionName ? ` · ${row.positionName}` : ""}</div>
                      {row.plannedLeave && <span className={styles.chip}>Planned: {row.plannedLeave.leaveTypeName}</span>}
                      {row.flags.map((flag) => <span key={flag} className={styles.flag}>{FLAG_LABEL[flag] ?? flag}</span>)}
                      {row.recordedElsewhere && <span className={styles.flag}>Recorded at {row.recordedElsewhere}</span>}
                    </div>
                  </div>
                  <div className={styles.marking}>
                    <div className={styles.statusButtons} role="group" aria-label={`Attendance for ${row.name}`}>
                      {quick.map((status) => (
                        <button key={status.id} type="button" disabled={!canEdit || saving || Boolean(row.recordedElsewhere)}
                          aria-pressed={current.statusId === status.id} title={status.label}
                          className={[styles.statusButton, current.statusId === status.id ? styles[`on${status.category}`] : ""].join(" ")}
                          onClick={() => setStatus(row, current.statusId === status.id ? null : status.id)}>
                          {status.short_code}<span className={styles.srOnly}> {status.label}</span>
                        </button>
                      ))}
                      {others.length > 0 && (
                        <Select aria-label={`Other status for ${row.name}`} disabled={!canEdit || saving} value={others.some((s) => s.id === current.statusId) ? current.statusId : ""}
                          onChange={(e) => setStatus(row, e.target.value || null)}>
                          <option value="">More…</option>
                          {others.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
                        </Select>
                      )}
                    </div>
                    <span className={styles.statusLabel}>{current.statusId ? statusById.get(current.statusId)?.label : "Unmarked"}</span>
                    {canEdit && (
                      <Input disabled={saving} aria-label={`Remarks for ${row.name}`} placeholder="Remarks (optional)" maxLength={300} value={current.remarks ?? ""} onChange={(e) => setRemarks(row, e.target.value)} />
                    )}
                    {!canEdit && current.remarks && <span className={styles.meta}>{current.remarks}</span>}
                  </div>
                </li>
              );
            })}
          </ul>
          {filtered.length > PAGE_SIZE && <Pagination page={page} pageSize={PAGE_SIZE} total={filtered.length} onPageChange={setPage} />}
          {!filtered.length && <p className={styles.empty}>No employees match these filters.</p>}
        </>
      )}

      {(canEdit || (data.permissions.finalize && !finalized)) && data.rows.length > 0 && (
        <div className={styles.actionBar}>
          <span className={styles.meta}>{saving ? "Saving draft…" : unsaved ? `${unsaved} unsaved change${unsaved > 1 ? "s" : ""}` : "All changes saved"}</span>
          {canEdit && <Button variant="secondary" loading={saving} disabled={!unsaved} onClick={saveDraft}>Save draft</Button>}
          {data.permissions.finalize && !finalized && <Button disabled={saving} onClick={() => setReviewing(true)}>Review and finalize</Button>}
        </div>
      )}

      <ConfirmActionDialog open={Boolean(confirmAction)} onClose={() => setConfirmAction(null)} title={confirmAction?.title} message={confirmAction?.message}
        confirmLabel={confirmAction?.confirmLabel} variant={confirmAction?.variant} onConfirm={async () => confirmAction?.run()} />

      {reviewing && (
        <FinalizeDialog data={data} counts={counts} unmarked={unmarked} unsaved={unsaved}
          onSave={saveDraft}
          onClose={() => setReviewing(false)}
          onDone={(text) => { setReviewing(false); setMessage({ tone: "success", text }); setReloadKey((k) => k + 1); }} />
      )}
    </div>
  );
}

function FinalizeDialog({ data, counts, unmarked, unsaved, onSave, onClose, onDone }) {
  const titleId = useId();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const flagged = data.rows.filter((r) => r.flags.length).length;

  async function confirm() {
    setBusy(true);
    setError("");
    try {
      if (unsaved && !(await onSave())) throw new Error("Save your changes first.");
      const fresh = (await attendanceApi.sheet(data.siteId, data.date)).data;
      const result = await attendanceApi.finalize({ siteId: data.siteId, date: data.date, revision: fresh.session.revision });
      onDone(result.data.alreadyFinalized ? "This day was already finalized." : `Attendance finalized for ${result.data.records} employee(s).`);
    } catch (e) {
      setError(e.details?.unmarked ? `${e.details.unmarked.length} employee(s) are still unmarked: ${e.details.unmarked.slice(0, 5).map((u) => u.name).join(", ")}${e.details.unmarked.length > 5 ? "…" : ""}` : e.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open onClose={onClose} title="Review and finalize" labelledBy={titleId}>
      <p>{data.date} · {data.rows.length} employee(s)</p>
      <ul className={styles.reviewList}>
        {CATEGORY_ORDER.filter((cat) => counts[cat]).map((cat) => <li key={cat}>{CATEGORY_LABEL[cat]}: <strong>{counts[cat]}</strong></li>)}
      </ul>
      {unmarked > 0 && <p className={styles.error} role="alert">{unmarked} employee(s) are still unmarked. Mark everyone before finalizing.</p>}
      {flagged > 0 && <p className={styles.notice}>{flagged} employee(s) have a flag to check (planned leave, another site or holiday).</p>}
      {unsaved > 0 && <p className={styles.notice}>Your {unsaved} unsaved change(s) will be saved first.</p>}
      <p className={styles.meta}>After finalizing, changes need a correction with a reason.</p>
      {error && <p className={styles.error} role="alert">{error}</p>}
      <div className={styles.dialogActions}>
        <Button variant="secondary" onClick={onClose}>Cancel</Button>
        <Button loading={busy} disabled={unmarked > 0} onClick={confirm}>Finalize</Button>
      </div>
    </Dialog>
  );
}
