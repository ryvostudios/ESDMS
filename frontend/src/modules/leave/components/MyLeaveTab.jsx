import { useCallback, useEffect, useMemo, useState } from "react";
import { useAuth } from "../../../core/auth/AuthContext.jsx";
import { Button } from "../../../shared/components/Button.jsx";
import { ConfirmActionDialog } from "../../../shared/components/ConfirmActionDialog.jsx";
import { Dialog } from "../../../shared/components/Dialog.jsx";
import { FormField, Input, Select, Textarea } from "../../../shared/components/FormField.jsx";
import { ErrorState, LoadingState } from "../../../shared/components/StatePanel.jsx";
import { StatusBadge } from "../../../shared/components/StatusBadge.jsx";
import { formatDate } from "../../../shared/utilities/datetime.js";
import { leaveApi } from "../api.js";
import { categoryOf, days, statusOf } from "../leave-format.js";
import styles from "../Leave.module.css";
import { RequestSummary, RequestThread } from "./RequestThread.jsx";

const FILTERS = [
  ["ALL", "All"], ["PENDING", "Pending"], ["INFO", "Needs your answer"], ["APPROVED", "Approved"],
  ["REJECTED", "Not approved"], ["CLOSED", "Withdrawn / cancelled"],
];
const matches = (r, f) => f === "ALL"
  || (f === "PENDING" && ["SUBMITTED", "CANCELLATION_REQUESTED"].includes(r.status))
  || (f === "INFO" && r.status === "INFO_REQUESTED")
  || (f === "APPROVED" && r.status === "APPROVED")
  || (f === "REJECTED" && r.status === "REJECTED")
  || (f === "CLOSED" && r.status === "CANCELLED");
const MAX_FILE = 5 * 1024 * 1024;
const EMPTY_FORM = { kind: "LEAVE", leaveTypeId: "", startDate: "", endDate: "", halfDay: false, reason: "", handoverNotes: "", amendsRequestId: null };

// Employee leave and rotation self-service (My Workforce → Leave). View,
// apply and withdraw are independently permission-gated: a view-only user
// never even requests the category list.
export function MyLeaveTab() {
  const { hasPermission } = useAuth();
  const canView = hasPermission("leave.self.view");
  const canCreate = hasPermission("leave.self.create");
  const canCancel = hasPermission("leave.self.cancel");
  const canRotation = hasPermission("rotation.self.view");

  const [requests, setRequests] = useState(null);
  const [balances, setBalances] = useState([]);
  const [types, setTypes] = useState([]);
  const [error, setError] = useState(null);
  const [filter, setFilter] = useState("ALL");
  const [openId, setOpenId] = useState(null);
  const [withdrawId, setWithdrawId] = useState(null);
  // "Request leave" / "Request rotation" quick actions (?apply=LEAVE|ROTATION).
  const [form, setForm] = useState(() => {
    const apply = new URLSearchParams(window.location.search).get("apply");
    return apply === "ROTATION" && canRotation ? { ...EMPTY_FORM, kind: "ROTATION" } : EMPTY_FORM;
  });
  useEffect(() => {
    if (canCreate && new URLSearchParams(window.location.search).get("apply")) document.getElementById("leave-apply")?.scrollIntoView?.({ block: "start" });
  }, [canCreate, requests]);

  const load = useCallback(async () => {
    setError(null);
    if (canView) {
      try {
        const [r, b] = await Promise.all([leaveApi.mine(), leaveApi.myBalances()]);
        setRequests(r.data);
        setBalances(b.data);
      } catch (e) {
        setError(e.message || "Unable to load your leave.");
        setRequests((current) => current ?? []);
      }
    } else setRequests([]);
    if (!canCreate) return;
    try {
      const t = await leaveApi.types();
      setTypes(t.data);
      setForm((f) => (f.leaveTypeId || !t.data[0] ? f : { ...f, leaveTypeId: t.data[0].id }));
    } catch (e) {
      setError(e.message || "Unable to load leave application options.");
    }
  }, [canView, canCreate]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, [load]);

  const closeDetail = useCallback(() => setOpenId(null), []);
  const closeWithdraw = useCallback(() => setWithdrawId(null), []);
  const waiting = useMemo(() => (requests ?? []).filter((r) => r.status === "INFO_REQUESTED"), [requests]);
  const upcoming = useMemo(() => (requests ?? []).filter((r) => ["APPROVED", "CANCELLATION_REQUESTED"].includes(r.status) && r.end_date >= new Date().toISOString().slice(0, 10))
    .sort((a, b) => a.start_date.localeCompare(b.start_date)), [requests]);

  if (!requests) return <LoadingState message="Loading your leave…" />;

  function startChange(r) {
    setForm({ ...EMPTY_FORM, kind: r.kind, leaveTypeId: r.leave_type_id ?? "", startDate: r.start_date, endDate: r.end_date, amendsRequestId: r.id });
    setOpenId(null);
    document.getElementById("leave-apply")?.scrollIntoView?.({ behavior: "smooth" });
  }

  return (
    <div className={styles.page}>
      {error && <ErrorState message={error} onRetry={load} />}

      {canView && balances.length > 0 && <BalanceCards balances={balances} />}

      {waiting.length > 0 && (
        <section className={styles.card} aria-label="Questions waiting for your answer">
          <h3 className={styles.sectionTitle}>Waiting for your answer</h3>
          {waiting.map((r) => (
            <div key={r.id} className={styles.section}>
              <p className={styles.question}><strong>{categoryOf(r)}, {formatDate(r.start_date)}:</strong> {r.latest_question}</p>
              <div className={styles.formActions}><Button onClick={() => setOpenId(r.id)}>Answer</Button></div>
            </div>
          ))}
        </section>
      )}

      {upcoming.length > 0 && (
        <section className={styles.card}>
          <h3 className={styles.sectionTitle}>Upcoming time off</h3>
          <ul className={styles.list}>
            {upcoming.map((r) => (
              <li key={r.id} className={styles.row}>
                <span className={styles.rowMain}>
                  <span className={styles.rowTitle}>{categoryOf(r)} · {days(r.durationDays)}</span>
                  <span className={styles.meta}>{formatDate(r.start_date)} – {formatDate(r.end_date)}</span>
                </span>
                <StatusBadge tone={statusOf(r).tone} label={statusOf(r).label} />
              </li>
            ))}
          </ul>
        </section>
      )}

      {canCreate && (
        <ApplyForm types={types} form={form} setForm={setForm} canRotation={canRotation}
          onSubmitted={async () => { setForm((f) => ({ ...EMPTY_FORM, leaveTypeId: f.leaveTypeId })); await load(); }} />
      )}

      {canView && (
        <section className={styles.section}>
          <h3 className={styles.sectionTitle}>My requests</h3>
          <ul className={styles.chips} aria-label="Filter requests">
            {FILTERS.map(([key, label]) => (
              <li key={key}><button type="button" className={[styles.chip, filter === key ? styles.chipActive : ""].join(" ")} aria-pressed={filter === key} onClick={() => setFilter(key)}>{label}</button></li>
            ))}
          </ul>
          {requests.length === 0 && <p className={styles.empty}>No leave requests yet.</p>}
          <ul className={styles.list}>
            {requests.filter((r) => matches(r, filter)).map((r) => {
              const s = statusOf(r);
              return (
                <li key={r.id} className={styles.row}>
                  <span className={styles.rowMain}>
                    <span className={styles.rowTitle}>{categoryOf(r)} · {days(r.durationDays ?? r.requested_days)}</span>
                    <span className={styles.meta}>{formatDate(r.start_date)} – {formatDate(r.end_date)}</span>
                  </span>
                  <StatusBadge tone={s.tone} label={s.label} />
                  <span className={styles.rowActions}>
                    <Button variant="secondary" onClick={() => setOpenId(r.id)}>Details</Button>
                    {["SUBMITTED", "INFO_REQUESTED"].includes(r.status) && canCancel && (
                      <Button variant="danger" onClick={() => setWithdrawId(r.id)}>Withdraw</Button>
                    )}
                  </span>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      <ConfirmActionDialog open={Boolean(withdrawId)} onClose={closeWithdraw} title="Withdraw this request?" variant="danger" confirmLabel="Withdraw"
        message="The request will be closed and nothing will be deducted." onConfirm={async () => { await leaveApi.withdraw(withdrawId); await load(); }} />
      {openId && <RequestDialog id={openId} onClose={closeDetail} onChanged={load} onChange={startChange} />}
    </div>
  );
}

function BalanceCards({ balances }) {
  const metered = balances.filter((b) => b.setup === "ACTIVE");
  const pending = balances.filter((b) => b.setup === "NO_ENTITLEMENT_YET");
  return (
    <section className={styles.section} aria-label="Leave balances">
      <h3 className={styles.sectionTitle}>Leave balances</h3>
      {metered.length === 0 && <p className={styles.empty}>HR hasn't set up a leave balance for you yet. Unlimited categories (such as unpaid leave) can still be requested.</p>}
      <div className={styles.cards}>
        {metered.map((b) => {
          const total = Math.max(b.availableDays + b.reservedDays + b.usedDays + b.expiredDays, 0.0001);
          const pct = (n) => `${(n / total) * 100}%`;
          return (
            <div key={b.leaveTypeId} className={styles.card}>
              <div className={styles.stat}><span className={styles.statValue}>{days(b.availableDays)}</span><span className={styles.statLabel}>{b.name} available</span></div>
              <div className={styles.split} role="img" aria-label={`${b.availableDays} available, ${b.reservedDays} booked, ${b.usedDays} used, ${b.expiredDays} expired`}>
                <span className={styles.segAvailable} style={{ width: pct(b.availableDays) }} />
                <span className={styles.segReserved} style={{ width: pct(b.reservedDays) }} />
                <span className={styles.segUsed} style={{ width: pct(b.usedDays) }} />
                <span className={styles.segExpired} style={{ width: pct(b.expiredDays) }} />
              </div>
              <span className={styles.meta}>Booked {days(b.reservedDays)} · used {days(b.usedDays)}{b.expiredDays ? ` · expired ${days(b.expiredDays)}` : ""}{b.pendingDays ? ` · ${days(b.pendingDays)} awaiting decision` : ""}</span>
              {b.nextExpiry && <span className={styles.warning}>{days(b.nextExpiry.days)} expire on {formatDate(b.nextExpiry.date)}</span>}
            </div>
          );
        })}
      </div>
      {pending.length > 0 && <p className={styles.meta}>Not allocated yet: {pending.map((b) => b.name).join(", ")}.</p>}
      <ul className={styles.legend}>
        <li><span className={[styles.dot, styles.segAvailable].join(" ")} /> Available</li>
        <li><span className={[styles.dot, styles.segReserved].join(" ")} /> Booked</li>
        <li><span className={[styles.dot, styles.segUsed].join(" ")} /> Used</li>
        <li><span className={[styles.dot, styles.segExpired].join(" ")} /> Expired</li>
      </ul>
    </section>
  );
}

function ApplyForm({ types, form, setForm, canRotation, onSubmitted }) {
  const [files, setFiles] = useState([]);
  const [preview, setPreview] = useState(null);
  const [message, setMessage] = useState(null);
  const [busy, setBusy] = useState(false);
  const type = types.find((t) => t.id === form.leaveTypeId);
  const rules = form.kind === "LEAVE" ? type?.currentVersion : null;
  const body = useMemo(() => ({
    kind: form.kind, startDate: form.startDate, endDate: form.halfDay ? form.startDate : form.endDate, halfDay: form.halfDay,
    ...(form.kind === "LEAVE" ? { leaveTypeId: form.leaveTypeId } : {}),
    ...(form.reason.trim() ? { reason: form.reason.trim() } : {}),
    ...(form.handoverNotes.trim() ? { handoverNotes: form.handoverNotes.trim() } : {}),
    ...(form.amendsRequestId ? { amendsRequestId: form.amendsRequestId } : {}),
  }), [form]);
  const ready = form.startDate && (form.halfDay || form.endDate) && (form.kind === "ROTATION" || form.leaveTypeId);

  useEffect(() => {
    if (!ready) return undefined;
    let live = true;
    const timer = setTimeout(() => {
      const probe = { kind: body.kind, startDate: body.startDate, endDate: body.endDate, halfDay: body.halfDay, ...(body.leaveTypeId ? { leaveTypeId: body.leaveTypeId } : {}) };
      leaveApi.preview(probe).then((r) => live && setPreview({ ok: r.data })).catch((e) => live && setPreview({ error: e.message }));
    }, 300);
    return () => { live = false; clearTimeout(timer); };
  }, [body, ready]);

  const set = (patch) => { setForm((f) => ({ ...f, ...patch })); setMessage(null); };

  async function submit(event) {
    event.preventDefault();
    setMessage(null);
    if (files.some((f) => f.size > MAX_FILE)) return setMessage({ error: "Each file must be 5 MB or smaller." });
    setBusy(true);
    try {
      await leaveApi.submit(body, files);
      setFiles([]);
      setPreview(null);
      setMessage({ ok: form.amendsRequestId ? "Change submitted. Your approved request stays in place until HR approves the change." : "Request submitted. HR has been notified and you'll see updates here." });
      await onSubmitted();
    } catch (e) {
      setMessage({ error: e.message || "Unable to submit leave." });
    } finally {
      setBusy(false);
    }
  }

  const p = ready ? preview?.ok : null;
  return (
    <section className={styles.card} id="leave-apply">
      <h3 className={styles.sectionTitle}>{form.amendsRequestId ? "Change an approved request" : "Apply for leave"}</h3>
      {message?.ok && <p className={styles.success} role="status">{message.ok}</p>}
      {message?.error && <p className={styles.error} role="alert">{message.error}</p>}
      <form className={styles.form} onSubmit={submit}>
        {canRotation && !form.amendsRequestId && (
          <FormField label="Request type" htmlFor="leave-kind">
            <Select id="leave-kind" value={form.kind} onChange={(e) => set({ kind: e.target.value, halfDay: false })}>
              <option value="LEAVE">Leave</option>
              <option value="ROTATION">Rotation days</option>
            </Select>
          </FormField>
        )}
        {form.kind === "LEAVE" && (
          <FormField label="Leave type" htmlFor="leaveType">
            <Select id="leaveType" value={form.leaveTypeId} disabled={Boolean(form.amendsRequestId)} onChange={(e) => set({ leaveTypeId: e.target.value, halfDay: false })}>
              {types.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </Select>
          </FormField>
        )}
        <FormField label="Start date" htmlFor="startDate">
          <Input id="startDate" type="date" value={form.startDate} onChange={(e) => set({ startDate: e.target.value })} />
        </FormField>
        {!form.halfDay && (
          <FormField label="End date" htmlFor="endDate">
            <Input id="endDate" type="date" min={form.startDate || undefined} value={form.endDate} onChange={(e) => set({ endDate: e.target.value })} />
          </FormField>
        )}
        {rules?.halfDayAllowed && (
          <label className={styles.check}><input type="checkbox" checked={form.halfDay} onChange={(e) => set({ halfDay: e.target.checked })} /> Half day</label>
        )}
        <div className={[styles.wide].join(" ")}>
          {ready && preview?.error && <p className={styles.error} role="alert">{preview.error}</p>}
          {p && (
            <div className={styles.statRow} aria-live="polite">
              <div className={styles.stat}><span className={styles.statValue}>{days(p.durationDays)}</span><span className={styles.statLabel}>{p.metered ? "will be deducted" : "requested (not deducted)"}</span></div>
              {p.metered && <div className={styles.stat}><span className={styles.statValue}>{days(p.availableDays)}</span><span className={styles.statLabel}>available now</span></div>}
              {p.metered && <div className={styles.stat}><span className={styles.statValue}>{days(p.projectedRemainingDays)}</span><span className={styles.statLabel}>left after approval</span></div>}
            </div>
          )}
          {p && p.metered && !p.covered && <p className={styles.warning}>{p.coverageMessage}</p>}
          {p && p.paid === false && <p className={styles.notice}>This leave is unpaid.</p>}
        </div>
        <FormField label={`Reason${p?.requiresReason ? " (required)" : ""}`} htmlFor="reason">
          <Textarea id="reason" maxLength={1000} value={form.reason} onChange={(e) => set({ reason: e.target.value })} />
        </FormField>
        <FormField label="Handover notes (optional)" htmlFor="handover" hint="Who covers your duties and anything they should know.">
          <Textarea id="handover" maxLength={1000} value={form.handoverNotes} onChange={(e) => set({ handoverNotes: e.target.value })} />
        </FormField>
        <FormField label={`Supporting documents${p?.requiresDocument ? " (required)" : " (optional)"}`} htmlFor="leave-files" hint="PDF, JPEG or PNG, up to 5 MB each, at most 3.">
          <Input id="leave-files" type="file" multiple accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png"
            onChange={(e) => setFiles([...e.target.files].slice(0, 3))} />
        </FormField>
        <div className={[styles.formActions, styles.wide].join(" ")}>
          {form.amendsRequestId && <Button variant="secondary" onClick={() => set({ ...EMPTY_FORM, leaveTypeId: form.leaveTypeId })}>Cancel change</Button>}
          <Button type="submit" loading={busy}>Submit</Button>
        </div>
      </form>
    </section>
  );
}

function RequestDialog({ id, onClose, onChanged, onChange }) {
  const [request, setRequest] = useState(null);
  const [error, setError] = useState(null);
  const [answer, setAnswer] = useState("");
  const [cancelReason, setCancelReason] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => leaveApi.detail(id).then((r) => setRequest(r.data)).catch((e) => setError(e.message)), [id]);
  useEffect(() => {
    load();
  }, [load]);

  async function act(fn) {
    setBusy(true);
    setError(null);
    try {
      await fn();
      await Promise.all([load(), onChanged()]);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open onClose={onClose} title="Request details" labelledBy="leave-request-title">
      <div className={styles.dialogBody}>
        {error && <p className={styles.error} role="alert">{error}</p>}
        {!request ? <LoadingState /> : (
          <>
            <RequestSummary request={request} />
            {request.can.respond && (
              <div className={styles.section}>
                <p className={styles.question}>{[...request.messages].reverse().find((m) => m.kind === "CLARIFICATION")?.body}</p>
                <FormField label="Your answer" htmlFor="leave-answer">
                  <Textarea id="leave-answer" maxLength={4000} value={answer} onChange={(e) => setAnswer(e.target.value)} />
                </FormField>
                <div className={styles.formActions}>
                  <Button loading={busy} disabled={!answer.trim()} onClick={() => act(async () => { await leaveApi.respond(id, answer.trim()); setAnswer(""); })}>Send answer</Button>
                </div>
              </div>
            )}
            {request.can.requestCancellation && (
              <div className={styles.section}>
                <FormField label="Ask to cancel — reason" htmlFor="leave-cancel-reason" hint="Days you've already taken stay used; the rest are given back once HR confirms.">
                  <Textarea id="leave-cancel-reason" maxLength={1000} value={cancelReason} onChange={(e) => setCancelReason(e.target.value)} />
                </FormField>
                <div className={styles.formActions}>
                  {request.can.change && <Button variant="secondary" onClick={() => onChange({ id: request.id, kind: request.kind, leave_type_id: request.leaveTypeId, start_date: request.startDate, end_date: request.endDate })}>Change dates</Button>}
                  <Button variant="danger" loading={busy} disabled={cancelReason.trim().length < 3} onClick={() => act(() => leaveApi.requestCancellation(id, cancelReason.trim()))}>Request cancellation</Button>
                </div>
              </div>
            )}
            <RequestThread request={request} onChanged={load} />
          </>
        )}
        <div className={styles.dialogActions}><Button variant="secondary" onClick={onClose}>Close</Button></div>
      </div>
    </Dialog>
  );
}
