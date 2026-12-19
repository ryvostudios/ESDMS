import { useEffect, useState } from "react";
import { downloadBlob } from "../utilities/download.js";
import { Button } from "./Button.jsx";
import { FormField, Input, Select } from "./FormField.jsx";
import { LoadingState } from "./StatePanel.jsx";
import styles from "./WorkbookPanels.module.css";

const today = () => new Date().toISOString().slice(0, 10);

// Excel import (template, preview, atomic apply) and report download panels,
// shared by the Leave and Rotation modules. The server validates everything.
export function ImportPanel({ api, label }) {
  const [file, setFile] = useState(null);
  const [preview, setPreview] = useState(null);
  const [message, setMessage] = useState(null);
  const [busy, setBusy] = useState(false);
  const run = async (mode) => {
    setBusy(true);
    setMessage(null);
    try {
      const r = await api.importOpening(file, mode);
      if (mode === "apply") { setMessage({ ok: `Imported ${r.data.imported} row(s).` }); setPreview(null); } else setPreview(r.data);
    } catch (e) {
      setMessage({ error: e.message });
      if (e.details?.rows) setPreview(e.details);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className={styles.card}>
      <h3 className={styles.sectionTitle}>{label}</h3>
      <p className={styles.meta}>Download the template, fill one row per balance with its real earned and expiry dates, then preview. Nothing is saved until every row is valid and you choose Import.</p>
      <div className={styles.form}>
        <Button variant="secondary" onClick={async () => downloadBlob(await api.openingTemplate(), "opening_balances_template.xlsx")}>Download template</Button>
        <FormField label="Workbook (.xlsx)" htmlFor={`imp-${label}`}><Input id={`imp-${label}`} type="file" accept=".xlsx" onChange={(e) => { setFile(e.target.files[0] ?? null); setPreview(null); }} /></FormField>
        <div className={styles.formActions}>
          <Button variant="secondary" disabled={!file} loading={busy} onClick={() => run("preview")}>Preview</Button>
          <Button disabled={!preview?.valid} loading={busy} onClick={() => run("apply")}>Import</Button>
        </div>
      </div>
      {message?.ok && <p className={styles.success} role="status">{message.ok}</p>}
      {message?.error && <p className={styles.error} role="alert">{message.error}</p>}
      {preview && (
        <div className={styles.tableWrap}>
          <table className={styles.table}>
            <thead><tr><th>Row</th><th>Employee</th><th>Days</th><th>Earned</th><th>Expires</th><th>Problems</th></tr></thead>
            <tbody>{preview.rows.map((r) => (
              <tr key={r.rowNumber}><td>{r.rowNumber}</td><td>{r.name ?? r.employeeCode}{r.category ? ` · ${r.category}` : ""}</td><td>{r.days}</td><td>{r.earnedOn ?? "—"}</td><td>{r.expiresOn ?? "Never"}</td>
                <td>{r.errors.length ? <span className={styles.error}>{r.errors.join(" ")}</span> : "OK"}</td></tr>
            ))}</tbody>
          </table>
        </div>
      )}
    </section>
  );
}

export function ReportList({ load, download, types = [] }) {
  const [reports, setReports] = useState(null);
  const [from, setFrom] = useState(`${today().slice(0, 4)}-01-01`);
  const [to, setTo] = useState(`${today().slice(0, 4)}-12-31`);
  const [typeId, setTypeId] = useState("");
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(null);
  useEffect(() => { load().then((r) => setReports(r.data)).catch((e) => setError(e.message)); }, [load]);
  if (!reports) return error ? <p className={styles.error}>{error}</p> : <LoadingState />;
  return (
    <section className={styles.section}>
      <div className={styles.filters}>
        <FormField label="From" htmlFor="rep-from"><Input id="rep-from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></FormField>
        <FormField label="To" htmlFor="rep-to"><Input id="rep-to" type="date" value={to} onChange={(e) => setTo(e.target.value)} /></FormField>
        {types.length > 0 && <FormField label="Category" htmlFor="rep-type"><Select id="rep-type" value={typeId} onChange={(e) => setTypeId(e.target.value)}><option value="">All</option>{types.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</Select></FormField>}
      </div>
      {error && <p className={styles.error} role="alert">{error}</p>}
      <ul className={styles.list}>
        {reports.map((r) => (
          <li key={r.key} className={styles.row}>
            <span className={styles.rowMain}><span className={styles.rowTitle}>{r.title}</span><span className={styles.meta}>Excel workbook</span></span>
            <Button variant="secondary" loading={busy === r.key} onClick={async () => {
              setBusy(r.key);
              setError(null);
              try { await download(r.key, { from, to, ...(typeId ? { leaveTypeId: typeId } : {}) }); } catch (e) { setError(e.message); } finally { setBusy(null); }
            }}>Download</Button>
          </li>
        ))}
      </ul>
    </section>
  );
}

