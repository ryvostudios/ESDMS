// V2.1 Phase F: change status or department for several employees. Preview
// runs every permission and transition check without saving; Apply runs the
// normal single-employee operation for each person and reports each result.
import { useEffect, useState } from "react";
import { Dialog } from "../../../shared/components/Dialog.jsx";
import { Button } from "../../../shared/components/Button.jsx";
import { FormField, Input, Select, Textarea } from "../../../shared/components/FormField.jsx";
import { useOptionList } from "../../../shared/options/useOptionList.js";
import dialogStyles from "../../../shared/components/Dialog.module.css";
import * as api from "../api.js";

const STATUSES = ["ACTIVE", "INACTIVE", "RESIGNED", "TERMINATED"];

export function BulkEmployeesDialog({ action, employees, siteId, onClose, onDone }) {
  const separationReasons = useOptionList("separation_reason");
  const [values, setValues] = useState({ status: "INACTIVE", separationReason: "", departmentId: "", effectiveDate: new Date().toLocaleDateString("en-CA"), reason: "" });
  const [departments, setDepartments] = useState([]);
  const [result, setResult] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (action === "transfer" && siteId) api.listDepartments(siteId).then((r) => setDepartments(r.data)).catch(() => {});
  }, [action, siteId]);
  const set = (patch) => { setValues((v) => ({ ...v, ...patch })); setResult(null); };
  const separation = action === "status" && ["RESIGNED", "TERMINATED"].includes(values.status);
  const valid = values.reason.trim().length >= 3 && (!separation || values.separationReason) && (action !== "transfer" || values.effectiveDate);

  async function run(apply) {
    setBusy(true);
    setError(null);
    try {
      const body = action === "status"
        ? { action, employeeIds: employees.map((e) => e.id), status: values.status, reason: values.reason.trim(), ...(separation ? { separationReason: values.separationReason } : {}), apply }
        : { action, employeeIds: employees.map((e) => e.id), departmentId: values.departmentId || null, effectiveDate: values.effectiveDate, reason: values.reason.trim(), apply };
      const r = await api.bulkEmployees(body);
      setResult(r.data);
      if (apply) onDone();
    } catch (err) {
      setError(err.message || "Unable to process the selection.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open onClose={onClose} title={action === "status" ? "Change status" : "Change department"} labelledBy="bulk-employees-title">
      <p className={dialogStyles.message}>{employees.length} employee(s) selected. Preview checks every person first; nothing is saved until you apply.</p>
      {action === "status" ? (
        <>
          <FormField label="New status" htmlFor="bulk-status">
            <Select id="bulk-status" value={values.status} onChange={(e) => set({ status: e.target.value })}>{STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}</Select>
          </FormField>
          {separation && (
            <FormField label="Separation reason" htmlFor="bulk-separation" required>
              <Select id="bulk-separation" value={values.separationReason} onChange={(e) => set({ separationReason: e.target.value })}>
                <option value="">Select…</option>
                {separationReasons.options.map((o) => <option key={o.code} value={o.code}>{o.label}</option>)}
              </Select>
            </FormField>
          )}
        </>
      ) : (
        <>
          <FormField label="Department" htmlFor="bulk-department">
            <Select id="bulk-department" value={values.departmentId} onChange={(e) => set({ departmentId: e.target.value })}>
              <option value="">No department</option>
              {departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
            </Select>
          </FormField>
          <FormField label="Effective date" htmlFor="bulk-effective" required>
            <Input id="bulk-effective" type="date" value={values.effectiveDate} onChange={(e) => set({ effectiveDate: e.target.value })} />
          </FormField>
        </>
      )}
      <FormField label="Reason" htmlFor="bulk-employees-reason" required>
        <Textarea id="bulk-employees-reason" rows={2} maxLength={500} value={values.reason} onChange={(e) => set({ reason: e.target.value })} />
      </FormField>
      {result && (
        <ul aria-label="Results">
          {result.results.map((r) => {
            const who = employees.find((e) => e.id === r.employeeId);
            return <li key={r.index}>{who?.fullLegalName ?? r.name}: {r.ok ? (result.applied ? "done" : "ready") : `not possible: ${r.error}`}</li>;
          })}
        </ul>
      )}
      {error && <p className={dialogStyles.errorMessage} role="alert">{error}</p>}
      <div className={dialogStyles.actions}>
        <Button variant="secondary" onClick={onClose} disabled={busy}>{result?.applied ? "Close" : "Cancel"}</Button>
        {!result?.applied && <Button variant="secondary" onClick={() => run(false)} disabled={!valid} loading={busy && !result}>Preview</Button>}
        {!result?.applied && <Button onClick={() => run(true)} disabled={!valid || !result || result.succeeded === 0} loading={busy && Boolean(result)}>Apply to {result ? result.succeeded : 0} employee(s)</Button>}
      </div>
    </Dialog>
  );
}
