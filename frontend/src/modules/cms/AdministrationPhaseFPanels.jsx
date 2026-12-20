// V2.1 Phase F: Delegations (all temporary access), Corrections (where each
// record type is corrected) and Data Imports (master data from Excel).
import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { apiClient } from "../../core/api/client.js";
import { useAuth } from "../../core/auth/AuthContext.jsx";
import { Button } from "../../shared/components/Button.jsx";
import { FormField, Input, Select } from "../../shared/components/FormField.jsx";
import { ErrorState, LoadingState } from "../../shared/components/StatePanel.jsx";
import { StatusBadge } from "../../shared/components/StatusBadge.jsx";
import { formatDateTime } from "../../shared/utilities/datetime.js";
import { downloadBlob } from "../../shared/utilities/download.js";
import styles from "./CmsPage.module.css";

export function DelegationsPanel() {
  const { hasPermission } = useAuth();
  const canRevoke = hasPermission("permission_overrides.manage");
  const [rows, setRows] = useState(null);
  const [error, setError] = useState("");
  const [message, setMessage] = useState(null);
  const load = useCallback(() => apiClient.get("/users/delegations").then((r) => setRows(r.data)).catch((e) => setError(e.message)), []);
  useEffect(() => { load(); }, [load]);
  async function revoke(row) {
    setMessage(null);
    const path = row.kind === "BUNDLE" ? "bundles" : "permissions";
    try {
      await apiClient.del(`/users/${row.user_id}/${path}/${encodeURIComponent(row.code)}`);
      setMessage({ ok: `Revoked ${row.label} from ${row.full_name}.` });
      load();
    } catch (e) { setMessage({ error: e.message }); }
  }
  if (error) return <ErrorState message={error} onRetry={load} />;
  if (!rows) return <LoadingState />;
  return (
    <section className={styles.panel}>
      <h2>Delegations</h2>
      <p>Every time-limited or scheduled access grant still in force or yet to start. Expired grants stop working on their own; revoke ends one now.</p>
      {message?.ok && <p role="status">{message.ok}</p>}
      {message?.error && <p role="alert">{message.error}</p>}
      {rows.length === 0 ? <p>No temporary access is in force.</p> : (
        <table className={styles.table}>
          <thead><tr><th>Person</th><th>Access</th><th>From</th><th>Until</th><th>Granted by</th><th>Status</th>{canRevoke && <th />}</tr></thead>
          <tbody>{rows.map((r) => (
            <tr key={`${r.kind}-${r.user_id}-${r.code}`}>
              <td>{r.full_name}<br /><small>{r.email}</small></td>
              <td>{r.kind === "BUNDLE" ? `Bundle: ${r.label}` : r.label || r.code}</td>
              <td>{r.starts_at ? formatDateTime(r.starts_at) : "Now"}</td>
              <td>{r.expires_at ? formatDateTime(r.expires_at) : "No end"}</td>
              <td>{r.granted_by ?? "—"}</td>
              <td><StatusBadge tone={r.status === "ACTIVE" ? "success" : "neutral"} label={r.status === "ACTIVE" ? "Active" : "Scheduled"} /></td>
              {canRevoke && <td><Button variant="secondary" onClick={() => revoke(r)}>Revoke</Button></td>}
            </tr>
          ))}</tbody>
        </table>
      )}
    </section>
  );
}

// Corrections happen on the record itself, with its own rules and audit; this
// lists where, for the corrections this account may make.
const CORRECTIONS = [
  { permission: "employees.update", to: "/workforce/employees", title: "Employees", what: "Correct names, assignment typos and reverse the latest transfer; change status or department for several employees." },
  { permission: "attendance.reopen", to: "/attendance", title: "Attendance", what: "Reopen a finalized day; corrections go through Attendance › Corrections." },
  { permission: "receiving.confirm", to: "/receiving", title: "Receiving", what: "Reject a receipt recorded by mistake (it stays on record as voided)." },
  { permission: "procurement.purchase", to: "/ipos", title: "Purchases", what: "Reverse a purchase entry on its IPO." },
  { permission: "leave.adjust", to: "/workforce/leave-admin", title: "Leave balances", what: "Adjust balances one at a time or in bulk, with a reason." },
  { permission: "rotation.adjust", to: "/workforce/rotation", title: "Rotation balances", what: "Adjust rotation entitlements one at a time or in bulk." },
];
export function CorrectionsPanel() {
  const { hasPermission } = useAuth();
  return (
    <section className={styles.panel}>
      <h2>Records and corrections</h2>
      <p>Records are corrected where they live, so each correction keeps its own checks and history. Nothing here edits the database directly.</p>
      <ul>{CORRECTIONS.filter((c) => hasPermission(c.permission)).map((c) => (
        <li key={c.to}><Link to={c.to}>{c.title}</Link>: {c.what}</li>
      ))}</ul>
    </section>
  );
}

export function ImportsPanel() {
  const [kinds, setKinds] = useState(null);
  const [kind, setKind] = useState("");
  const [file, setFile] = useState(null);
  const [preview, setPreview] = useState(null);
  const [message, setMessage] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    apiClient.get("/cms/imports").then((r) => { setKinds(r.data); setKind(r.data[0]?.id ?? ""); }).catch((e) => setError(e.message));
  }, []);
  const current = kinds?.find((k) => k.id === kind);
  async function run(mode) {
    setBusy(true);
    setMessage(null);
    try {
      const form = new FormData();
      form.append("file", file);
      const r = await apiClient.post(`/cms/imports/${kind}?mode=${mode}`, form);
      if (mode === "apply") { setMessage({ ok: `Imported ${r.data.imported} row(s).` }); setPreview(null); } else setPreview(r.data);
    } catch (e) {
      setMessage({ error: e.message });
      if (e.details?.rows) setPreview(e.details);
    } finally { setBusy(false); }
  }
  if (error) return <ErrorState message={error} />;
  if (!kinds) return <LoadingState />;
  if (!kinds.length) return <section className={styles.panel}><h2>Data imports</h2><p>Your role can't import any master data.</p></section>;
  return (
    <section className={styles.panel}>
      <h2>Data imports</h2>
      <p>Download the template, fill one row per record, then preview. Nothing is saved until every row is valid; existing records are never changed.</p>
      <FormField label="What to import" htmlFor="import-kind">
        <Select id="import-kind" value={kind} onChange={(e) => { setKind(e.target.value); setPreview(null); setMessage(null); }}>
          {kinds.map((k) => <option key={k.id} value={k.id}>{k.label}</option>)}
        </Select>
      </FormField>
      <p><Button variant="secondary" onClick={async () => downloadBlob(await apiClient.getBlob(`/cms/imports/${kind}/template`), `${kind}-import-template.xlsx`)}>Download template</Button></p>
      <FormField label="Workbook (.xlsx)" htmlFor="import-file">
        <Input id="import-file" type="file" accept=".xlsx" onChange={(e) => { setFile(e.target.files[0] ?? null); setPreview(null); }} />
      </FormField>
      <p>
        <Button variant="secondary" disabled={!file} loading={busy} onClick={() => run("preview")}>Preview</Button>{" "}
        <Button disabled={!preview?.valid} loading={busy} onClick={() => run("apply")}>Import</Button>
      </p>
      {message?.ok && <p role="status">{message.ok}</p>}
      {message?.error && <p role="alert">{message.error}</p>}
      {preview && current && (
        <table className={styles.table}>
          <thead><tr><th>Row</th>{current.headers.map((h) => <th key={h}>{h}</th>)}<th>Problems</th></tr></thead>
          <tbody>{preview.rows.map((r) => (
            <tr key={r.rowNumber}><td>{r.rowNumber}</td>{current.headers.map((h) => <td key={h}>{r.values[h] || "—"}</td>)}<td>{r.errors.length ? r.errors.join(" ") : "OK"}</td></tr>
          ))}</tbody>
        </table>
      )}
    </section>
  );
}
