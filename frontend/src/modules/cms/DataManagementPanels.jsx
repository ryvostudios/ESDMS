// V2.1 Phase E: Data Management Center and Retention & Legal Holds. The
// database decides what may be deleted; this screen previews the exact
// scope, shows every blocker, and runs an operation only after typed
// confirmation and step-up (prompted by the API client).
import { useCallback, useEffect, useState } from "react";
import { apiClient } from "../../core/api/client.js";
import { useAuth } from "../../core/auth/AuthContext.jsx";
import { Button } from "../../shared/components/Button.jsx";
import { FormField, Input, Select, Textarea } from "../../shared/components/FormField.jsx";
import { ErrorState, LoadingState } from "../../shared/components/StatePanel.jsx";
import { StatusBadge } from "../../shared/components/StatusBadge.jsx";
import { formatDateTime } from "../../shared/utilities/datetime.js";
import { formatEnumLabel } from "../../shared/utilities/format.js";
import styles from "./CmsPage.module.css";

const KINDS = {
  PURGE_RECORDS: "Permanently delete selected withdrawn documents",
  DOCUMENT_CLEANUP: "Permanently delete every withdrawn document past retention",
  ACCOUNT_CLEANUP: "Remove unused inactive accounts",
  RETENTION_PURGE: "Permanently delete records past their approved retention period",
  MODULE_RESET: "Reset one module's records",
  BUSINESS_RESET: "Reset all business records (accounts kept)",
  FULL_RESET: "Full operational reset (CEO only)",
};
const MODULE_LABELS = { gate_pass: "Gate passes", fleet: "Drivers and vehicles", procurement: "Demands, IPOs, challans and receiving", catalog: "Material catalog", attendance: "Attendance", leave_rotation: "Leave and rotation", activity: "Notifications, jobs, exports and announcements" };
const RECORD_LABELS = { EMPLOYEE_RECORD: "Employee records (separated employees)", EMPLOYEE_DOCUMENT: "Withdrawn employee documents", EMPLOYEE_CONTRACT: "Ended employee contracts", ATTENDANCE: "Attendance records", LEAVE: "Decided leave requests", GATE_PASS: "Closed gate passes", PROCUREMENT: "Closed demands and IPOs", GOVERNANCE_AUDIT: "Administration audit (deletion evidence is always kept)" };
const STATUS_TONE = { PREVIEWED: "neutral", DB_COMMITTED: "warning", COMPLETED: "success", FAILED: "danger", CANCELLED: "neutral" };

export function DataManagementPanel() {
  const { user, hasPermission } = useAuth();
  const [overview, setOverview] = useState(null);
  const [error, setError] = useState("");
  const [kind, setKind] = useState("PURGE_RECORDS");
  const [module, setModule] = useState("activity");
  const [recordType, setRecordType] = useState("EMPLOYEE_RECORD");
  const [candidates, setCandidates] = useState([]);
  const [chosen, setChosen] = useState(new Set());
  const [operation, setOperation] = useState(null);
  const [confirmation, setConfirmation] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(null);
  const load = useCallback(() => apiClient.get("/cms/data-operations").then((r) => setOverview(r.data)).catch((e) => setError(e.message)), []);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    if (kind === "PURGE_RECORDS") apiClient.get("/recycle-bin").then((r) => setCandidates(r.data.map((d) => ({ id: d.entity_id, label: `${d.summary?.documentTypeName ?? "Document"} v${d.summary?.version ?? ""} · ${d.full_legal_name} · withdrawn ${formatDateTime(d.deleted_at)}` })))).catch(() => setCandidates([]));
    if (kind === "ACCOUNT_CLEANUP") apiClient.get("/users").then((r) => setCandidates(r.data.filter((u) => !u.isActive && !["CEO", "ARCHIVE_SERVICE"].includes(u.role)).map((u) => ({ id: u.id, label: `${u.fullName} · ${u.email}` })))).catch(() => setCandidates([]));
  }, [kind]);
  function chooseKind(next) {
    setKind(next); setChosen(new Set()); setOperation(null); setMessage(null); setCandidates([]);
  }
  if (error) return <ErrorState message={error} />;
  if (!overview) return <LoadingState />;
  const kinds = Object.keys(KINDS).filter((k) => k !== "FULL_RESET" || user.role === "CEO");
  const selectable = kind === "PURGE_RECORDS" || kind === "ACCOUNT_CLEANUP";
  const plan = operation?.plan;
  const blocked = plan && plan.blockers.length > 0;

  async function preview() {
    setBusy(true); setMessage(null);
    try {
      const scope = kind === "RETENTION_PURGE" ? { recordType } : kind === "MODULE_RESET" ? { module } : kind === "PURGE_RECORDS" ? { documentIds: [...chosen] } : kind === "ACCOUNT_CLEANUP" ? { userIds: [...chosen] } : {};
      const r = await apiClient.post("/cms/data-operations/preview", { kind, scope, idempotencyKey: crypto.randomUUID() });
      setOperation(r.data); setConfirmation("");
    } catch (e) { setMessage({ tone: "error", text: e.message }); } finally { setBusy(false); }
  }
  async function execute() {
    setBusy(true); setMessage(null);
    try {
      const r = await apiClient.post(`/cms/data-operations/${operation.id}/execute`, { confirmation });
      setOperation(null);
      setMessage({ tone: "success", text: r.data.status === "COMPLETED" ? `Done: ${r.data.result?.rowsRemoved ?? 0} record(s) removed.` : "Records removed. File clean-up is still running; use Resume if it does not finish." });
      await load();
    } catch (e) { setMessage({ tone: "error", text: e.message }); } finally { setBusy(false); }
  }
  async function resume(id) {
    try { await apiClient.post(`/cms/data-operations/${id}/resume`, {}); await load(); } catch (e) { setMessage({ tone: "error", text: e.message }); }
  }
  const phrase = operation ? overview.confirmations[operation.kind] : "";

  return (
    <>
      <p>Every operation is previewed first: the exact records and files, anything that blocks it (legal holds, retention, records that still depend on it, no recent verified backup). The database itself re-checks everything when you run it and refuses if anything changed. Removed data can only be recovered by restoring a verified backup (Backup &amp; Recovery). Permit and other systems are never affected.</p>
      <section className={styles.panel}>
        <h2>New operation</h2>
        <FormField label="Operation" htmlFor="dm-kind">
          <Select id="dm-kind" value={kind} onChange={(e) => chooseKind(e.target.value)}>
            {kinds.map((k) => <option key={k} value={k}>{KINDS[k]}</option>)}
          </Select>
        </FormField>
        {kind === "MODULE_RESET" && (
          <FormField label="Module" htmlFor="dm-module">
            <Select id="dm-module" value={module} onChange={(e) => { setModule(e.target.value); setOperation(null); }}>
              {overview.modules.map((m) => <option key={m} value={m}>{MODULE_LABELS[m] ?? m}</option>)}
            </Select>
          </FormField>
        )}
        {kind === "RETENTION_PURGE" && (
          <FormField label="Record type" htmlFor="dm-record-type" hint="Only records past an approved retention policy, not under a legal hold, with nothing else still referring to them.">
            <Select id="dm-record-type" value={recordType} onChange={(e) => { setRecordType(e.target.value); setOperation(null); }}>
              {Object.entries(RECORD_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </Select>
          </FormField>
        )}
        {selectable && (
          <fieldset>
            <legend>{kind === "PURGE_RECORDS" ? "Withdrawn documents" : "Inactive accounts"}</legend>
            {candidates.length === 0 ? <p className={styles.secondary}>Nothing to choose from.</p> : candidates.map((c) => (
              <label key={c.id} style={{ display: "block" }}>
                <input type="checkbox" checked={chosen.has(c.id)} onChange={() => setChosen((prev) => { const n = new Set(prev); if (n.has(c.id)) n.delete(c.id); else n.add(c.id); return n; })} /> {c.label}
              </label>
            ))}
          </fieldset>
        )}
        <Button onClick={preview} loading={busy && !operation} disabled={selectable && chosen.size === 0}>Preview</Button>
        {plan && (
          <div role="region" aria-label="Preview">
            <h3>Preview</h3>
            <p>{plan.tables.filter((t) => Number(t.rows) > 0).reduce((sum, t) => sum + Number(t.rows), 0)} record(s) and {plan.files} file(s) would be removed.</p>
            <ul>{plan.tables.filter((t) => Number(t.rows) > 0).map((t) => <li key={t.table}>{formatEnumLabel(t.table)}: {t.rows}</li>)}</ul>
            {plan.excluded && (
              <p className={styles.secondary}>Kept: {plan.excluded.legalHold} under legal hold, {plan.excluded.dependentRetention} with related records still inside their retention period, {plan.excluded.stillReferenced} still referred to by other records, {plan.excluded.outsideScope} outside your site.</p>
            )}
            {blocked ? (
              <div role="alert"><strong>This operation cannot run:</strong><ul>{plan.blockers.map((b) => <li key={b}>{b}</li>)}</ul></div>
            ) : hasPermission("data_management.execute") ? (
              <>
                <FormField label={`Type "${phrase}" to confirm`} htmlFor="dm-confirm" required>
                  <Input id="dm-confirm" value={confirmation} autoComplete="off" onChange={(e) => setConfirmation(e.target.value)} />
                </FormField>
                <Button variant="danger" onClick={execute} loading={busy} disabled={confirmation !== phrase}>Run operation</Button>
              </>
            ) : <p>You can preview but not run data operations.</p>}
          </div>
        )}
        {message && <p role={message.tone === "error" ? "alert" : "status"}>{message.text}</p>}
      </section>
      <section className={styles.panel}>
        <h2>Recent operations</h2>
        {overview.operations.length === 0 ? <p>None yet.</p> : overview.operations.map((o) => (
          <p key={o.id}>
            <StatusBadge tone={STATUS_TONE[o.status]} label={formatEnumLabel(o.status)} /> {KINDS[o.kind]}{o.scope?.module ? ` · ${MODULE_LABELS[o.scope.module]}` : ""} · {o.requested_by_name} · {formatDateTime(o.created_at)}
            {o.result ? ` · ${o.result.rowsRemoved} record(s)` : ""}
            {o.status === "DB_COMMITTED" && hasPermission("data_management.execute") && <>{" "}<Button variant="secondary" onClick={() => resume(o.id)}>Resume file clean-up</Button></>}
          </p>
        ))}
      </section>
      <section className={styles.panel}>
        <h2>Deletion evidence</h2>
        <p className={styles.secondary}>Permanent, append-only record of what was removed, when and by whom (content fingerprints only, never the content).</p>
        {overview.evidence.length === 0 ? <p>None.</p> : overview.evidence.map((e, i) => (
          <p key={i}>{formatDateTime(e.purged_at)} · {formatEnumLabel(e.entity_type)} {e.entity_id === "*" ? `(${e.row_count} records)` : ""} · {e.actor_name}</p>
        ))}
      </section>
    </>
  );
}

export function RetentionPanel() {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [form, setForm] = useState({ recordType: "", retentionMonths: "", basis: "" });
  const [hold, setHold] = useState({ scopeType: "RECORD_TYPE", recordType: "EMPLOYEE_DOCUMENT", employeeId: "", reason: "" });
  const [employees, setEmployees] = useState([]);
  const [search, setSearch] = useState("");
  const [message, setMessage] = useState(null);
  const load = useCallback(() => apiClient.get("/cms/retention").then((r) => setData(r.data)).catch((e) => setError(e.message)), []);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    if (hold.scopeType !== "EMPLOYEE" || search.trim().length < 2) return undefined;
    const t = setTimeout(() => apiClient.get(`/employees?search=${encodeURIComponent(search.trim())}&page=1&pageSize=20`).then((r) => setEmployees(r.data.items ?? r.data)).catch(() => setEmployees([])), 250);
    return () => clearTimeout(t);
  }, [search, hold.scopeType]);
  if (error) return <ErrorState message={error} />;
  if (!data) return <LoadingState />;
  const free = data.recordTypes.filter((t) => !data.policies.some((p) => p.record_type === t));
  const act = (fn, done) => fn().then(() => { setMessage({ tone: "success", text: done }); return load(); }).catch((e) => setMessage({ tone: "error", text: e.message }));

  return (
    <>
      <p>Retention periods are approved by your company; D-SET never assumes one. Without an approved policy, records of that type can never be permanently deleted. A legal hold blocks every deletion it covers until it is released.</p>
      {message && <p role={message.tone === "error" ? "alert" : "status"}>{message.text}</p>}
      <section className={styles.panel}>
        <h2>Retention policies</h2>
        {data.policies.length === 0 ? <p>No approved retention policies.</p> : data.policies.map((p) => (
          <PolicyRow key={`${p.id}-${p.revision}`} policy={p} onSave={(body, done) => act(() => apiClient.patch(`/cms/retention/policies/${p.id}`, { ...body, revision: p.revision }), done)} />
        ))}
        {free.length > 0 && (
          <form onSubmit={(e) => { e.preventDefault(); act(() => apiClient.post("/cms/retention/policies", { recordType: form.recordType || free[0], retentionMonths: Number(form.retentionMonths), basis: form.basis.trim() }), "Policy approved."); }}>
            <h3>Approve a retention period</h3>
            <FormField label="Record type" htmlFor="ret-type"><Select id="ret-type" value={form.recordType || free[0]} onChange={(e) => setForm({ ...form, recordType: e.target.value })}>{free.map((t) => <option key={t} value={t}>{formatEnumLabel(t)}</option>)}</Select></FormField>
            <FormField label="Keep for (months)" htmlFor="ret-months" required><Input id="ret-months" type="number" min="1" max="1200" value={form.retentionMonths} onChange={(e) => setForm({ ...form, retentionMonths: e.target.value })} /></FormField>
            <FormField label="Basis (law, contract or company decision)" htmlFor="ret-basis" required><Textarea id="ret-basis" rows={2} maxLength={500} value={form.basis} onChange={(e) => setForm({ ...form, basis: e.target.value })} /></FormField>
            <Button type="submit" disabled={!(Number(form.retentionMonths) >= 1) || form.basis.trim().length < 5}>Approve policy</Button>
          </form>
        )}
      </section>
      <section className={styles.panel}>
        <h2>Legal holds</h2>
        {data.holds.length === 0 ? <p>No legal holds.</p> : data.holds.map((h) => (
          <HoldRow key={h.id} hold={h} onRelease={(reason) => act(() => apiClient.post(`/cms/retention/holds/${h.id}/release`, { reason }), "Hold released.")} />
        ))}
        <form onSubmit={(e) => { e.preventDefault(); act(() => apiClient.post("/cms/retention/holds", hold.scopeType === "EMPLOYEE" ? { scopeType: "EMPLOYEE", employeeId: hold.employeeId, reason: hold.reason.trim() } : { scopeType: "RECORD_TYPE", recordType: hold.recordType, reason: hold.reason.trim() }), "Hold placed."); }}>
          <h3>Place a legal hold</h3>
          <FormField label="Covers" htmlFor="hold-scope"><Select id="hold-scope" value={hold.scopeType} onChange={(e) => setHold({ ...hold, scopeType: e.target.value })}><option value="RECORD_TYPE">A type of record</option><option value="EMPLOYEE">One employee's records</option></Select></FormField>
          {hold.scopeType === "RECORD_TYPE" ? (
            <FormField label="Record type" htmlFor="hold-type"><Select id="hold-type" value={hold.recordType} onChange={(e) => setHold({ ...hold, recordType: e.target.value })}>{data.recordTypes.map((t) => <option key={t} value={t}>{formatEnumLabel(t)}</option>)}</Select></FormField>
          ) : (
            <>
              <FormField label="Find employee" htmlFor="hold-search"><Input id="hold-search" value={search} placeholder="Name or Employee ID" onChange={(e) => setSearch(e.target.value)} /></FormField>
              <FormField label="Employee" htmlFor="hold-employee"><Select id="hold-employee" value={hold.employeeId} onChange={(e) => setHold({ ...hold, employeeId: e.target.value })}><option value="">Choose…</option>{employees.map((e) => <option key={e.id} value={e.id}>{e.fullLegalName ?? e.full_legal_name} ({e.employeeCode ?? e.employee_code})</option>)}</Select></FormField>
            </>
          )}
          <FormField label="Reason" htmlFor="hold-reason" required><Textarea id="hold-reason" rows={2} maxLength={500} value={hold.reason} onChange={(e) => setHold({ ...hold, reason: e.target.value })} /></FormField>
          <Button type="submit" disabled={hold.reason.trim().length < 5 || (hold.scopeType === "EMPLOYEE" && !hold.employeeId)}>Place hold</Button>
        </form>
      </section>
    </>
  );
}

function PolicyRow({ policy, onSave }) {
  const [months, setMonths] = useState(String(policy.retention_months));
  return (
    <p>
      <strong>{formatEnumLabel(policy.record_type)}</strong>: {policy.retention_months} month(s) · {policy.basis} · approved by {policy.approved_by_name} {policy.is_active ? "" : "· inactive"}{" "}
      <Input aria-label={`Months for ${policy.record_type}`} type="number" min="1" max="1200" value={months} onChange={(e) => setMonths(e.target.value)} style={{ width: "6rem" }} />{" "}
      <Button variant="secondary" disabled={Number(months) === policy.retention_months || !(Number(months) >= 1)} onClick={() => onSave({ retentionMonths: Number(months) }, "Policy updated.")}>Save</Button>{" "}
      <Button variant="secondary" onClick={() => onSave({ isActive: !policy.is_active }, policy.is_active ? "Policy deactivated." : "Policy reactivated.")}>{policy.is_active ? "Deactivate" : "Reactivate"}</Button>
    </p>
  );
}

function HoldRow({ hold, onRelease }) {
  const [reason, setReason] = useState("");
  const active = !hold.released_at;
  return (
    <p>
      <StatusBadge tone={active ? "warning" : "neutral"} label={active ? "Active" : "Released"} /> {hold.scope_type === "EMPLOYEE" ? hold.employee_label : formatEnumLabel(hold.record_type)} · {hold.reason} · placed by {hold.placed_by_name} {formatDateTime(hold.placed_at)}
      {active && (
        <>
          {" "}<Input aria-label="Release reason" placeholder="Release reason" value={reason} onChange={(e) => setReason(e.target.value)} style={{ width: "14rem" }} />{" "}
          <Button variant="secondary" disabled={reason.trim().length < 5} onClick={() => onRelease(reason.trim())}>Release</Button>
        </>
      )}
    </p>
  );
}
