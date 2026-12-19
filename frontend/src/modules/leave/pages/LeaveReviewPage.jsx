import { useCallback, useEffect, useState } from "react";
import { useAuth } from "../../../core/auth/AuthContext.jsx";
import { Button } from "../../../shared/components/Button.jsx";
import { Dialog } from "../../../shared/components/Dialog.jsx";
import { FormField, Input, Select, Textarea } from "../../../shared/components/FormField.jsx";
import { ErrorState, LoadingState } from "../../../shared/components/StatePanel.jsx";
import { StatusBadge } from "../../../shared/components/StatusBadge.jsx";
import { formatDate } from "../../../shared/utilities/datetime.js";
import { leaveApi } from "../api.js";
import { RequestSummary, RequestThread } from "../components/RequestThread.jsx";
import { categoryOf, days, statusOf } from "../leave-format.js";
import styles from "../Leave.module.css";

const ATTENDANCE_LABEL = { PRESENT: "Present", ABSENT: "Absent", LEAVE: "Leave", ROTATION: "Rotation", OFF_DUTY: "Off duty", PUBLIC_HOLIDAY: "Holiday", HALF_DAY: "Half day", OTHER: "Other" };

// HR and Upper Management review workspace. HR sees their scope (both
// stages, for oversight); an Upper Management reviewer sees what's assigned
// to them. Every action is re-checked by the server.
export function LeaveReviewPage() {
  const { hasPermission } = useAuth();
  const isHr = hasPermission("leave.review", "leave.review_department", "leave.approve");
  const [filters, setFilters] = useState({ status: "OPEN", kind: "", stage: isHr ? "" : "MINE" });
  const [rows, setRows] = useState(null);
  const [error, setError] = useState(null);
  const [selected, setSelected] = useState(null);
  // V2.1 Phase F: approve several submitted requests at once. Each request
  // goes through the same approval (authority, stage, revision) one by one.
  const canBulk = hasPermission("leave.approve");
  const [picked, setPicked] = useState(new Set());
  const [bulkResult, setBulkResult] = useState(null);
  const [bulkBusy, setBulkBusy] = useState(false);
  async function approvePicked() {
    setBulkBusy(true);
    const outcomes = [];
    for (const r of rows.filter((row) => picked.has(row.id))) {
      try { await leaveApi.approve(r.id, { revision: r.revision }); outcomes.push({ name: r.full_legal_name, ok: true }); }
      catch (e) { outcomes.push({ name: r.full_legal_name, ok: false, error: e.message }); }
    }
    setBulkResult(outcomes);
    setPicked(new Set());
    setBulkBusy(false);
    load();
  }

  const load = useCallback(() => {
    setError(null);
    const params = Object.fromEntries(Object.entries(filters).filter(([, v]) => v));
    return leaveApi.queue(params).then((r) => setRows(r.data)).catch((e) => setError(e.message));
  }, [filters]);
  useEffect(() => {
    load();
  }, [load]);

  return (
    <div className={styles.page}>
      <div className={styles.header}>
        <h1 className={styles.title}>Leave and rotation review</h1>
      </div>
      <div className={styles.filters}>
        <FormField label="Status" htmlFor="q-status">
          <Select id="q-status" value={filters.status} onChange={(e) => setFilters((f) => ({ ...f, status: e.target.value }))}>
            <option value="OPEN">Needs action</option>
            <option value="SUBMITTED">Awaiting review</option>
            <option value="INFO_REQUESTED">Waiting for employee</option>
            <option value="CANCELLATION_REQUESTED">Cancellation requested</option>
            <option value="APPROVED">Approved</option>
            <option value="REJECTED">Not approved</option>
            <option value="CANCELLED">Cancelled / withdrawn</option>
            <option value="ALL">All</option>
          </Select>
        </FormField>
        <FormField label="Type" htmlFor="q-kind">
          <Select id="q-kind" value={filters.kind} onChange={(e) => setFilters((f) => ({ ...f, kind: e.target.value }))}>
            <option value="">Leave and rotation</option>
            <option value="LEAVE">Leave</option>
            <option value="ROTATION">Rotation</option>
          </Select>
        </FormField>
        {isHr && (
          <FormField label="Reviewer" htmlFor="q-stage">
            <Select id="q-stage" value={filters.stage} onChange={(e) => setFilters((f) => ({ ...f, stage: e.target.value }))}>
              <option value="">Everyone</option>
              <option value="HR">With HR</option>
              <option value="UM">With Upper Management</option>
            </Select>
          </FormField>
        )}
        <FormField label="From" htmlFor="q-from"><Input id="q-from" type="date" value={filters.from ?? ""} onChange={(e) => setFilters((f) => ({ ...f, from: e.target.value }))} /></FormField>
        <FormField label="To" htmlFor="q-to"><Input id="q-to" type="date" value={filters.to ?? ""} onChange={(e) => setFilters((f) => ({ ...f, to: e.target.value }))} /></FormField>
      </div>
      {error && <ErrorState message={error} onRetry={load} />}
      {!rows && !error && <LoadingState message="Loading requests…" />}
      {rows && (
        <div className={styles.workspace}>
          <section aria-label="Requests">
            {rows.length === 0 && <p className={styles.empty}>Nothing here. New requests appear as soon as employees submit them.</p>}
            {canBulk && rows.length > 0 && (
              <p><Button variant="secondary" disabled={!picked.size || bulkBusy} loading={bulkBusy} onClick={approvePicked}>Approve selected ({picked.size})</Button></p>
            )}
            {bulkResult && (
              <div role="status">{bulkResult.filter((o) => o.ok).length} approved{bulkResult.some((o) => !o.ok) ? `; not approved: ${bulkResult.filter((o) => !o.ok).map((o) => `${o.name} (${o.error})`).join("; ")}` : ""}.</div>
            )}
            <ul className={styles.list}>
              {rows.map((r) => {
                const s = statusOf(r);
                return (
                  <li key={r.id} style={canBulk ? { display: "flex", alignItems: "center", gap: 8 } : undefined}>
                    {canBulk && (r.status === "SUBMITTED"
                      ? <input type="checkbox" aria-label={`Select ${r.full_legal_name}`} checked={picked.has(r.id)} onChange={() => setPicked((prev) => { const next = new Set(prev); if (next.has(r.id)) next.delete(r.id); else next.add(r.id); return next; })} />
                      : <span style={{ width: 13 }} />)}
                    <button type="button" className={[styles.row, styles.rowButton, selected === r.id ? styles.rowSelected : ""].join(" ")} onClick={() => setSelected(r.id)} aria-current={selected === r.id}>
                      <span className={styles.rowMain}>
                        <span className={styles.rowTitle}>{r.full_legal_name} · {categoryOf(r)}</span>
                        <span className={styles.meta}>{r.employee_code}{r.department_name ? ` · ${r.department_name}` : ""} · {formatDate(r.start_date)} – {formatDate(r.end_date)} · {days(r.durationDays)}</span>
                        {r.assigned_reviewer_name && <span className={styles.meta}>With {r.assigned_reviewer_name}</span>}
                      </span>
                      <StatusBadge tone={s.tone} label={s.label} />
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
          <section aria-label="Request detail">
            {selected ? <ReviewDetail key={selected} id={selected} onChanged={load} /> : <p className={styles.empty}>Choose a request to review it.</p>}
          </section>
        </div>
      )}
    </div>
  );
}

function ReviewDetail({ id, onChanged }) {
  const [request, setRequest] = useState(null);
  const [error, setError] = useState(null);
  const [dialog, setDialog] = useState(null);
  const close = useCallback(() => setDialog(null), []);
  const load = useCallback(() => leaveApi.detail(id).then((r) => setRequest(r.data)).catch((e) => setError(e.message)), [id]);
  useEffect(() => {
    load();
  }, [load]);

  async function done() {
    await Promise.all([load(), onChanged()]);
  }

  if (error) return <ErrorState message={error} onRetry={load} />;
  if (!request) return <LoadingState />;
  const can = request.can;
  const e = request.entitlement;
  return (
    <div className={styles.card}>
      {request.employee ? <p className={styles.meta}>{request.employee.name} · {request.employee.code}</p> : <p className={styles.notice}>This is your own request. You can follow it here but not decide it.</p>}
      <RequestSummary request={request} staff={Boolean(request.employee)} />
      {e && (
        <div className={styles.statRow} aria-label="Entitlement">
          <div className={styles.stat}><span className={styles.statValue}>{days(e.availableDays)}</span><span className={styles.statLabel}>available</span></div>
          <div className={styles.stat}><span className={styles.statValue}>{days(e.reservedDays)}</span><span className={styles.statLabel}>already booked</span></div>
          {e.nextExpiry && <div className={styles.stat}><span className={styles.statValue}>{formatDate(e.nextExpiry.date)}</span><span className={styles.statLabel}>{days(e.nextExpiry.days)} expire</span></div>}
        </div>
      )}
      {!request.metered && <p className={styles.meta}>Not deducted from any balance.</p>}
      {request.staffing?.length > 0 && (
        <p className={styles.warning} role="status">
          Staffing warning (advisory): approving leaves {request.staffing[0].scope === "department" ? "the department" : "the site"} with {request.staffing[0].available} available against a minimum of {request.staffing[0].minimum} on {request.staffing.length === 1 ? formatDate(request.staffing[0].date) : `${request.staffing.length} day(s) from ${formatDate(request.staffing[0].date)}`}. You can still approve.
        </p>
      )}
      {request.overlaps?.length > 0 && (
        <div className={styles.section}>
          <h4 className={styles.sectionTitle}>Overlapping requests</h4>
          <ul className={styles.list}>
            {request.overlaps.map((o) => (
              <li key={o.id} className={styles.row}>
                <span className={styles.rowMain}><span className={styles.rowTitle}>{o.sameEmployee ? "This employee" : o.employeeName} · {categoryOf(o)}</span>
                  <span className={styles.meta}>{formatDate(o.startDate)} – {formatDate(o.endDate)}</span></span>
                <StatusBadge tone={statusOf(o).tone} label={statusOf(o).label} />
              </li>
            ))}
          </ul>
        </div>
      )}
      {request.attendance === null && <p className={styles.meta}>Attendance information unavailable.</p>}
      {request.attendance?.length > 0 && (
        <p className={styles.meta}>Attendance in this period: {request.attendance.map((a) => `${formatDate(a.date)} ${ATTENDANCE_LABEL[a.category] ?? a.category}`).join(" · ")}</p>
      )}
      <div className={styles.rowActions}>
        {can.decide && <Button onClick={() => setDialog("approve")}>Approve</Button>}
        {can.decide && <Button variant="danger" onClick={() => setDialog("reject")}>Reject</Button>}
        {can.requestInfo && <Button variant="secondary" onClick={() => setDialog("info")}>Ask for information</Button>}
        {can.transfer && <Button variant="secondary" onClick={() => setDialog("transfer")}>Transfer to Upper Management</Button>}
        {can.returnToHr && <Button variant="secondary" onClick={() => setDialog("return")}>Return to HR</Button>}
        {can.decideCancellation && <Button onClick={() => setDialog("cancel-yes")}>Confirm cancellation</Button>}
        {can.decideCancellation && <Button variant="secondary" onClick={() => setDialog("cancel-no")}>Keep approved</Button>}
        {can.note && <AttachButton id={id} onDone={load} />}
      </div>
      <RequestThread request={request} staff onChanged={load} />
      {dialog && <ActionDialog kind={dialog} request={request} onClose={close} onDone={done} />}
    </div>
  );
}

function AttachButton({ id, onDone }) {
  const [error, setError] = useState(null);
  return (
    <>
      <label className={styles.check}>
        <span>Attach internal document</span>
        <input type="file" accept=".pdf,.jpg,.jpeg,.png" onChange={async (e) => {
          const file = e.target.files[0];
          e.target.value = "";
          if (!file) return;
          try { await leaveApi.attach(id, file, true); await onDone(); } catch (err) { setError(err.message); }
        }} />
      </label>
      {error && <p className={styles.error} role="alert">{error}</p>}
    </>
  );
}

const TITLES = {
  approve: "Approve request", reject: "Reject request", info: "Ask the employee for information", transfer: "Transfer to Upper Management",
  return: "Return to HR", "cancel-yes": "Confirm cancellation", "cancel-no": "Keep the absence approved",
};

function ActionDialog({ kind, request, onClose, onDone }) {
  const [text, setText] = useState("");
  const [note, setNote] = useState("");
  const [search, setSearch] = useState("");
  const [reviewers, setReviewers] = useState(null);
  const [reviewer, setReviewer] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  useEffect(() => {
    if (kind !== "transfer") return undefined;
    let live = true;
    const timer = setTimeout(() => leaveApi.reviewers(request.id, search).then((r) => live && setReviewers(r.data)).catch((e) => live && setError(e.message)), 200);
    return () => { live = false; clearTimeout(timer); };
  }, [kind, request.id, search]);

  const requiredText = kind === "info";
  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    const revision = request.revision;
    try {
      if (kind === "approve") await leaveApi.approve(request.id, { reason: text || undefined, internalNote: note || undefined, revision });
      if (kind === "reject") await leaveApi.reject(request.id, { reason: text || undefined, internalNote: note || undefined, revision });
      if (kind === "info") await leaveApi.requestInfo(request.id, { question: text, revision });
      if (kind === "transfer") await leaveApi.transfer(request.id, { reviewerUserId: reviewer, note: note || undefined, revision });
      if (kind === "return") await leaveApi.returnToHr(request.id, { note: note || undefined, revision });
      if (kind === "cancel-yes" || kind === "cancel-no") await leaveApi.decideCancellation(request.id, { approve: kind === "cancel-yes", reason: text || undefined, revision });
      await onDone();
      onClose();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open onClose={onClose} title={TITLES[kind]} labelledBy="leave-action-title">
      <form className={styles.dialogBody} onSubmit={submit}>
        {kind === "transfer" && (
          <>
            <FormField label="Find a reviewer" htmlFor="rv-search"><Input id="rv-search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Name or email" /></FormField>
            {reviewers?.length === 0 && <p className={styles.empty}>No active Upper Management reviewer can decide requests for this site.</p>}
            <ul className={styles.list} role="radiogroup" aria-label="Reviewers">
              {reviewers?.map((r) => (
                <li key={r.id}><label className={[styles.row, reviewer === r.id ? styles.rowSelected : ""].join(" ")}>
                  <span className={styles.rowMain}><span className={styles.rowTitle}>{r.name}</span><span className={styles.meta}>{r.email}</span></span>
                  <input type="radio" name="reviewer" value={r.id} checked={reviewer === r.id} onChange={() => setReviewer(r.id)} />
                </label></li>
              ))}
            </ul>
          </>
        )}
        {["approve", "reject", "info", "cancel-yes", "cancel-no"].includes(kind) && (
          <FormField label={kind === "info" ? "Your question (required)" : "Note to the employee (optional)"} htmlFor="act-text">
            <Textarea id="act-text" maxLength={kind === "info" ? 4000 : 1000} value={text} onChange={(e) => setText(e.target.value)} />
          </FormField>
        )}
        {["approve", "reject", "transfer", "return"].includes(kind) && (
          <FormField label="Internal note (optional, staff only)" htmlFor="act-note">
            <Textarea id="act-note" maxLength={2000} value={note} onChange={(e) => setNote(e.target.value)} />
          </FormField>
        )}
        {error && <p className={styles.error} role="alert">{error}</p>}
        <div className={styles.dialogActions}>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" variant={kind === "reject" ? "danger" : "primary"} loading={busy}
            disabled={(requiredText && text.trim().length < 3) || (kind === "transfer" && !reviewer)}>{TITLES[kind].split(" ")[0] === "Ask" ? "Send question" : TITLES[kind]}</Button>
        </div>
      </form>
    </Dialog>
  );
}
