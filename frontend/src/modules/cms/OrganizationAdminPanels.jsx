// V2.1 Phase C: Sites, Option Lists and Units of Measure. The server enforces
// permissions and integrity (an item in use is archived, never deleted);
// errors are shown inside the confirmation dialog.
import { useCallback, useEffect, useState } from "react";
import { apiClient } from "../../core/api/client.js";
import { Button } from "../../shared/components/Button.jsx";
import { FormField, Input, Select } from "../../shared/components/FormField.jsx";
import { ConfirmActionDialog } from "../../shared/components/ConfirmActionDialog.jsx";
import { ErrorState, LoadingState } from "../../shared/components/StatePanel.jsx";
import { StatusBadge } from "../../shared/components/StatusBadge.jsx";
import { invalidateOptionList } from "../../shared/options/useOptionList.js";
import styles from "./CmsPage.module.css";

function useRows(path) {
  const [rows, setRows] = useState(null);
  const [error, setError] = useState("");
  const load = useCallback(() => apiClient.get(path).then((r) => { setRows(r.data); setError(""); }).catch((e) => setError(e.message)), [path]);
  useEffect(() => { load(); }, [load]);
  return { rows, error, load };
}

// One confirmation for archive / restore / delete.
function LifecycleButtons({ name, isActive, locked, onArchive, onRestore, onDelete }) {
  const [pending, setPending] = useState(null);
  const actions = {
    archive: { label: "Archive", message: `Archive ${name}? It stays on existing records but cannot be chosen for new ones.`, run: onArchive, variant: "danger" },
    restore: { label: "Restore", message: `Restore ${name}? It can be chosen again.`, run: onRestore, variant: "primary" },
    delete: { label: "Delete", message: `Permanently delete ${name}? Only possible if it was never used; otherwise archive it.`, run: onDelete, variant: "danger" },
  };
  if (locked) return <span className={styles.secondary}>Required by D-SET</span>;
  const action = pending && actions[pending];
  return (
    <>
      {isActive ? <Button variant="secondary" onClick={() => setPending("archive")}>Archive</Button> : <Button variant="secondary" onClick={() => setPending("restore")}>Restore</Button>}{" "}
      <Button variant="danger" onClick={() => setPending("delete")}>Delete</Button>
      <ConfirmActionDialog
        open={Boolean(action)}
        onClose={() => setPending(null)}
        title={action ? `${action.label} ${name}?` : ""}
        message={action?.message ?? ""}
        confirmLabel={action?.label ?? ""}
        variant={action?.variant}
        onConfirm={async () => { await action.run(); setPending(null); }}
      />
    </>
  );
}

function RenameField({ id, label, initial, onSave }) {
  const [value, setValue] = useState(initial);
  const [message, setMessage] = useState("");
  return (
    <form className={styles.inlineForm} onSubmit={async (e) => { e.preventDefault(); try { await onSave(value.trim()); setMessage("Saved"); } catch (err) { setMessage(err.message); } }}>
      <FormField label={label} htmlFor={id}><Input id={id} value={value} maxLength={150} onChange={(e) => { setValue(e.target.value); setMessage(""); }} /></FormField>
      <Button type="submit" variant="secondary" disabled={!value.trim() || value.trim() === initial}>Save</Button>
      {message && <span role="status" className={styles.secondary}>{message}</span>}
    </form>
  );
}

function CreateForm({ fields, submitLabel, onCreate }) {
  const blank = Object.fromEntries(fields.map((f) => [f.name, ""]));
  const [values, setValues] = useState(blank);
  const [error, setError] = useState("");
  return (
    <form className={styles.panel} onSubmit={async (e) => {
      e.preventDefault();
      try { await onCreate(values); setValues(blank); setError(""); } catch (err) { setError(err.message); }
    }}>
      {fields.map((f) => (
        <FormField key={f.name} label={f.label} htmlFor={`new-${f.name}`} hint={f.hint} required>
          <Input id={`new-${f.name}`} value={values[f.name]} maxLength={f.max} onChange={(e) => setValues({ ...values, [f.name]: e.target.value })} required />
        </FormField>
      ))}
      {error && <p role="alert">{error}</p>}
      <Button type="submit">{submitLabel}</Button>
    </form>
  );
}

export function SitesPanel() {
  const { rows, error, load } = useRows("/cms/site-admin");
  if (error) return <ErrorState message={error} />;
  if (!rows) return <LoadingState />;
  const act = (path, method = "post") => async () => { await apiClient[method](path, method === "post" ? {} : undefined); await load(); };
  return (
    <>
      <p>A site's code is permanent because it appears on issued documents and in imports; its name can change. A site with current employees or active user accounts cannot be archived, and a site that was ever used cannot be deleted.</p>
      <CreateForm submitLabel="Add site" fields={[{ name: "code", label: "Site code", max: 20, hint: "2–20 capital letters, digits or hyphens. Cannot be changed later." }, { name: "name", label: "Site name", max: 150 }]}
        onCreate={async (v) => { await apiClient.post("/cms/site-admin", v); await load(); }} />
      <div className={styles.cards}>
        {rows.map((site) => (
          <section className={styles.panel} key={site.id}>
            <h2>{site.name} <StatusBadge tone={site.is_active ? "success" : "neutral"} label={site.is_active ? "Active" : "Archived"} /></h2>
            <p className={styles.secondary}>{site.code} · {site.active_employees} current employee(s) · {site.active_users} active user(s)</p>
            <RenameField id={`site-name-${site.id}`} label="Name" initial={site.name} onSave={async (name) => { await apiClient.patch(`/cms/site-admin/${site.id}`, { name }); await load(); }} />
            <LifecycleButtons name={`site “${site.name}”`} isActive={site.is_active}
              onArchive={act(`/cms/site-admin/${site.id}/archive`)} onRestore={act(`/cms/site-admin/${site.id}/restore`)} onDelete={act(`/cms/site-admin/${site.id}`, "del")} />
          </section>
        ))}
      </div>
    </>
  );
}

export function UnitsPanel() {
  const { rows, error, load } = useRows("/cms/units-of-measure");
  if (error) return <ErrorState message={error} />;
  if (!rows) return <LoadingState />;
  const act = (path, method = "post") => async () => { await apiClient[method](path, method === "post" ? {} : undefined); await load(); };
  return (
    <>
      <p>Archiving a unit hides it from new catalog choices; existing catalog entries and past demands keep it. A unit used in the catalog cannot be deleted.</p>
      <CreateForm submitLabel="Add unit" fields={[{ name: "code", label: "Code", max: 20, hint: "Short code, e.g. KG. Cannot be changed later." }, { name: "name", label: "Name", max: 100 }]}
        onCreate={async (v) => { await apiClient.post("/cms/units-of-measure", v); await load(); }} />
      <div className={styles.cards}>
        {rows.map((unit) => (
          <section className={styles.panel} key={unit.id}>
            <h2>{unit.name} <StatusBadge tone={unit.is_active ? "success" : "neutral"} label={unit.is_active ? "Active" : "Archived"} /></h2>
            <p className={styles.secondary}>{unit.code} · used by {unit.catalog_uses} catalog item(s)</p>
            <RenameField id={`unit-name-${unit.id}`} label="Name" initial={unit.name} onSave={async (name) => { await apiClient.patch(`/cms/units-of-measure/${unit.id}`, { name }); await load(); }} />
            <LifecycleButtons name={`unit “${unit.name}”`} isActive={unit.is_active}
              onArchive={act(`/cms/units-of-measure/${unit.id}/archive`)} onRestore={act(`/cms/units-of-measure/${unit.id}/restore`)} onDelete={act(`/cms/units-of-measure/${unit.id}`, "del")} />
          </section>
        ))}
      </div>
    </>
  );
}

export function OptionListsPanel() {
  const { rows: lists, error } = useRows("/cms/option-lists");
  const [listKey, setListKey] = useState("");
  const key = listKey || lists?.[0]?.key || "";
  if (error) return <ErrorState message={error} />;
  if (!lists) return <LoadingState />;
  return (
    <>
      <p>Options shown in D-SET forms. Archived options stay on existing records but cannot be chosen again; an option that was ever used cannot be deleted. Options marked “Required by D-SET” drive built-in rules.</p>
      <FormField label="Option list" htmlFor="option-list">
        <Select id="option-list" value={key} onChange={(e) => setListKey(e.target.value)}>
          {lists.map((list) => <option key={list.key} value={list.key}>{list.label}</option>)}
        </Select>
      </FormField>
      {key && <OptionList key={key} listKey={key} />}
    </>
  );
}

function OptionList({ listKey }) {
  const { rows, error, load } = useRows(`/cms/options/${listKey}`);
  const reload = async () => { invalidateOptionList(listKey); await load(); };
  if (error) return <ErrorState message={error} />;
  if (!rows) return <LoadingState />;
  const base = `/cms/option-lists/${listKey}`;
  const act = (path, method = "post") => async () => { await apiClient[method](path, method === "post" ? {} : undefined); await reload(); };
  return (
    <>
      <CreateForm submitLabel="Add option" fields={[{ name: "label", label: "Label", max: 80 }, { name: "code", label: "Code", max: 40, hint: "Capital letters, digits and underscores, e.g. CONTRACTOR. Cannot be changed later." }]}
        onCreate={async (v) => { await apiClient.post(base, { code: v.code.trim().toUpperCase(), label: v.label.trim() }); await reload(); }} />
      <div className={styles.cards}>
        {rows.map((option) => (
          <section className={styles.panel} key={option.code}>
            <h2>{option.label} <StatusBadge tone={option.isActive ? "success" : "neutral"} label={option.isActive ? "Active" : "Archived"} /></h2>
            <p className={styles.secondary}>{option.code}</p>
            <RenameField id={`option-label-${option.code}`} label="Label" initial={option.label} onSave={async (label) => { await apiClient.patch(`${base}/${option.code}`, { label }); await reload(); }} />
            <LifecycleButtons name={`“${option.label}”`} isActive={option.isActive} locked={option.isSystem}
              onArchive={act(`${base}/${option.code}/archive`)} onRestore={act(`${base}/${option.code}/restore`)} onDelete={act(`${base}/${option.code}`, "del")} />
          </section>
        ))}
      </div>
    </>
  );
}
