// V2.1 Phase D: create an account (one-time temporary password) and correct
// an account's details. The server enforces permission, site scope and the
// delegation boundary; step-up is prompted by the API client.
import { useEffect, useState } from "react";
import { Dialog } from "../../../shared/components/Dialog.jsx";
import { Button } from "../../../shared/components/Button.jsx";
import { FormField, Input, Select, Textarea } from "../../../shared/components/FormField.jsx";
import { formatEnumLabel } from "../../../shared/utilities/format.js";
import dialogStyles from "../../../shared/components/Dialog.module.css";
import * as api from "../api.js";

function useAssignmentOptions(open) {
  const [options, setOptions] = useState({ sites: [], departments: [] });
  useEffect(() => {
    if (!open) return;
    api.userAssignmentOptions().then((r) => setOptions(r.data)).catch(() => {});
  }, [open]);
  return options;
}

export function CreateAccountDialog({ open, roleOptions, onClose, onCreated }) {
  const options = useAssignmentOptions(open);
  const blank = { fullName: "", email: "", role: roleOptions[0] ?? "EMPLOYEE", siteId: "", departmentId: "" };
  const [values, setValues] = useState(blank);
  const [created, setCreated] = useState(null);
  const [error, setError] = useState(null);
  const [submitting, setSubmitting] = useState(false);
  const siteId = values.siteId || options.sites[0]?.id || "";
  const set = (patch) => setValues((v) => ({ ...v, ...patch }));
  function close() { setValues(blank); setCreated(null); setError(null); onClose(); }

  async function submit(event) {
    event.preventDefault();
    if (submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      const result = await api.createUser({
        fullName: values.fullName.trim(), email: values.email.trim(), role: values.role,
        ...(siteId ? { siteId } : {}), ...(values.departmentId ? { departmentId: values.departmentId } : {}),
      });
      setCreated(result.data);
      onCreated();
    } catch (err) {
      setError(err.message || "Unable to create the account.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Dialog open={open} onClose={close} title="Create account" labelledBy="create-account-title">
      {created ? (
        <>
          <p className={dialogStyles.message}>
            {created.full_name}'s account is ready. Give them this one-time temporary password privately; they must choose their own password at first sign-in. It will not be shown again.
          </p>
          <p role="status"><strong>{created.temporaryPassword}</strong></p>
          <div className={dialogStyles.actions}><Button onClick={close}>Done</Button></div>
        </>
      ) : (
        <form onSubmit={submit}>
          <FormField label="Full name" htmlFor="new-account-name" required>
            <Input id="new-account-name" value={values.fullName} maxLength={150} onChange={(e) => set({ fullName: e.target.value })} required />
          </FormField>
          <FormField label="Sign-in email" htmlFor="new-account-email" required>
            <Input id="new-account-email" type="email" value={values.email} autoComplete="off" onChange={(e) => set({ email: e.target.value })} required />
          </FormField>
          <FormField label="Role" htmlFor="new-account-role" required>
            <Select id="new-account-role" value={values.role} onChange={(e) => set({ role: e.target.value })}>
              {roleOptions.map((role) => <option key={role} value={role}>{formatEnumLabel(role)}</option>)}
            </Select>
          </FormField>
          {options.sites.length > 1 && (
            <FormField label="Site" htmlFor="new-account-site" required>
              <Select id="new-account-site" value={siteId} onChange={(e) => set({ siteId: e.target.value, departmentId: "" })}>
                {options.sites.map((site) => <option key={site.id} value={site.id}>{site.name}</option>)}
              </Select>
            </FormField>
          )}
          <FormField label="Department (optional)" htmlFor="new-account-department">
            <Select id="new-account-department" value={values.departmentId} onChange={(e) => set({ departmentId: e.target.value })}>
              <option value="">None</option>
              {options.departments.filter((d) => d.site_id === siteId).map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
            </Select>
          </FormField>
          {error && <p className={dialogStyles.errorMessage} role="alert">{error}</p>}
          <div className={dialogStyles.actions}>
            <Button variant="secondary" type="button" onClick={close} disabled={submitting}>Cancel</Button>
            <Button type="submit" loading={submitting}>Create account</Button>
          </div>
        </form>
      )}
    </Dialog>
  );
}

export function EditDetailsDialog({ open, user, onClose, onSaved }) {
  const options = useAssignmentOptions(open);
  // Seeded once per user: the parent remounts this dialog with key={user.id}.
  const [values, setValues] = useState(() => ({ fullName: user?.fullName ?? "", siteId: user?.siteId ?? "", departmentId: user?.departmentId ?? "", reason: "" }));
  const [error, setError] = useState(null);
  const [submitting, setSubmitting] = useState(false);
  const set = (patch) => setValues((v) => ({ ...v, ...patch }));
  function close() { setError(null); onClose(); }

  async function submit(event) {
    event.preventDefault();
    if (submitting) return;
    if (values.reason.trim().length < 5) { setError("Please give a reason of at least 5 characters."); return; }
    setSubmitting(true);
    setError(null);
    try {
      const body = { fullName: values.fullName.trim(), departmentId: values.departmentId || null, reason: values.reason.trim() };
      if (values.siteId && values.siteId !== user.siteId) body.siteId = values.siteId;
      await api.changeUserDetails(user.id, body);
      await onSaved();
    } catch (err) {
      setError(err.message || "Unable to save the account details.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Dialog open={open} onClose={close} title="Edit account details" labelledBy="edit-account-title">
      <form onSubmit={submit}>
        <FormField label="Full name" htmlFor="edit-account-name" required>
          <Input id="edit-account-name" value={values.fullName} maxLength={150} onChange={(e) => set({ fullName: e.target.value })} required />
        </FormField>
        {options.sites.length > 1 && (
          <FormField label="Site" htmlFor="edit-account-site" hint="Accounts linked to an employee follow that employee's transfers instead.">
            <Select id="edit-account-site" value={values.siteId} onChange={(e) => set({ siteId: e.target.value, departmentId: "" })}>
              {options.sites.map((site) => <option key={site.id} value={site.id}>{site.name}</option>)}
            </Select>
          </FormField>
        )}
        <FormField label="Department" htmlFor="edit-account-department">
          <Select id="edit-account-department" value={values.departmentId} onChange={(e) => set({ departmentId: e.target.value })}>
            <option value="">None</option>
            {options.departments.filter((d) => !values.siteId || d.site_id === values.siteId).map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
          </Select>
        </FormField>
        <FormField label="Reason" htmlFor="edit-account-reason" required>
          <Textarea id="edit-account-reason" value={values.reason} rows={2} maxLength={500} onChange={(e) => set({ reason: e.target.value })} />
        </FormField>
        {error && <p className={dialogStyles.errorMessage} role="alert">{error}</p>}
        <div className={dialogStyles.actions}>
          <Button variant="secondary" type="button" onClick={close} disabled={submitting}>Cancel</Button>
          <Button type="submit" loading={submitting}>Save details</Button>
        </div>
      </form>
    </Dialog>
  );
}
