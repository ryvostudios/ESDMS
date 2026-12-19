// V2.1 Phase D: one balance adjustment for several employees. Preview runs
// the real ledger rules without saving; Apply saves all or nothing.
import { useState } from "react";
import { Dialog } from "./Dialog.jsx";
import { Button } from "./Button.jsx";
import { FormField, Input, Textarea } from "./FormField.jsx";
import styles from "./Dialog.module.css";

const today = () => new Date().toLocaleDateString("en-CA");

export function BulkAdjustDialog({ open, title, employees, onClose, onRun, onApplied }) {
  const [form, setForm] = useState({ days: "", reason: "", effectiveDate: today() });
  const [preview, setPreview] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const set = (patch) => { setForm((f) => ({ ...f, ...patch })); setPreview(null); };
  const valid = Number(form.days) !== 0 && Number.isFinite(Number(form.days)) && form.reason.trim().length >= 3;

  async function run(apply) {
    setBusy(true);
    setError(null);
    try {
      const result = await onRun({ employeeIds: employees.map((e) => e.employeeId), days: Number(form.days), reason: form.reason.trim(), effectiveDate: form.effectiveDate, apply });
      if (apply && result.applied) { onApplied(); onClose(); return; }
      setPreview(result);
      if (apply && !result.applied) setError("Nothing was saved because at least one row was refused.");
    } catch (err) {
      setError(err.message || "Unable to run the adjustment.");
    } finally {
      setBusy(false);
    }
  }
  const nameOf = (id) => employees.find((e) => e.employeeId === id)?.name ?? id;

  return (
    <Dialog open={open} onClose={onClose} title={title} labelledBy="bulk-adjust-title">
      <p className={styles.message}>{employees.length} employee(s) selected. Use a positive number to add days and a negative number to remove them. Nothing is saved until you apply, and nothing is saved if any row is refused.</p>
      <FormField label="Days" htmlFor="bulk-days" required>
        <Input id="bulk-days" type="number" step="0.5" value={form.days} onChange={(e) => set({ days: e.target.value })} />
      </FormField>
      <FormField label="Effective date" htmlFor="bulk-date" required>
        <Input id="bulk-date" type="date" value={form.effectiveDate} onChange={(e) => set({ effectiveDate: e.target.value })} />
      </FormField>
      <FormField label="Reason" htmlFor="bulk-reason" required>
        <Textarea id="bulk-reason" rows={2} maxLength={500} value={form.reason} onChange={(e) => set({ reason: e.target.value })} />
      </FormField>
      {preview && (
        <ul aria-label="Preview">
          {preview.results.map((r) => (
            <li key={r.index}>{r.name ?? nameOf(r.employeeId)}: {r.ok ? `${r.balanceBeforeDays} → ${r.balanceAfterDays} days` : `refused: ${r.error}`}</li>
          ))}
        </ul>
      )}
      {error && <p className={styles.errorMessage} role="alert">{error}</p>}
      <div className={styles.actions}>
        <Button variant="secondary" onClick={onClose} disabled={busy}>Cancel</Button>
        <Button variant="secondary" onClick={() => run(false)} disabled={!valid} loading={busy && !preview}>Preview</Button>
        <Button onClick={() => run(true)} disabled={!valid || !preview || preview.failed > 0} loading={busy && Boolean(preview)}>Apply to all</Button>
      </div>
    </Dialog>
  );
}
