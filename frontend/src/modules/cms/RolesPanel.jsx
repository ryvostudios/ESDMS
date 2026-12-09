import { useEffect, useMemo, useState } from "react";
import { apiClient } from "../../core/api/client.js";
import { useAuth } from "../../core/auth/AuthContext.jsx";
import { Button } from "../../shared/components/Button.jsx";
import { FormField, Input, Select, Textarea } from "../../shared/components/FormField.jsx";
import { ErrorState, LoadingState } from "../../shared/components/StatePanel.jsx";
import { StatusBadge } from "../../shared/components/StatusBadge.jsx";
import { formatEnumLabel } from "../../shared/utilities/format.js";
import styles from "./RolesPanel.module.css";

const AUDIENCE = { NONE: "None", HR: "HR fields", MANAGEMENT: "Management fields", ALL: "All fields (CEO only)" };
const EMPTY = { id: null, name: "", description: "", fieldAudience: "NONE", permissions: [], revision: 1 };

// Roles & Permissions. The server enforces every ceiling; the screen shows
// what can't be granted and why instead of hiding it.
export function RolesPanel() {
  const { hasPermission } = useAuth();
  const canManage = hasPermission("roles.manage");
  const [roles, setRoles] = useState(null);
  const [catalog, setCatalog] = useState(null);
  const [templates, setTemplates] = useState([]);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(null);
  const [draft, setDraft] = useState(null);
  const [message, setMessage] = useState("");
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let active = true;
    Promise.all([apiClient.get("/roles"), apiClient.get("/roles/catalog"), apiClient.get("/roles/templates")])
      .then(([r, c, t]) => {
        if (!active) return;
        setRoles(r.data);
        setCatalog(c.data);
        setTemplates(t.data);
      })
      .catch((e) => active && setError(e.message));
    return () => {
      active = false;
    };
  }, [reloadKey]);

  useEffect(() => {
    if (!selected) return undefined;
    let active = true;
    apiClient.get(`/roles/${selected}`).then((r) => {
      if (active) setDraft({ ...r.data, detail: r.data });
    }).catch((e) => active && setMessage(e.message));
    return () => {
      active = false;
    };
  }, [selected, reloadKey]);

  if (error) return <ErrorState message={error} />;
  if (!roles || !catalog) return <LoadingState message="Loading roles…" />;

  const visible = roles.filter((role) => role.name.toLowerCase().includes(query.toLowerCase()));
  const reload = () => setReloadKey((key) => key + 1);

  function startNew(template) {
    setSelected(null);
    setMessage("");
    setDraft({ ...EMPTY, name: template?.name ?? "", description: template?.description ?? "", permissions: template?.grantable ?? [], templateKey: template?.key, editable: true });
  }
  function duplicate(role) {
    setSelected(null);
    setDraft({ ...EMPTY, name: `Copy of ${formatEnumLabel(role.name)}`.slice(0, 60), description: role.description, fieldAudience: role.fieldAudience === "ALL" ? "NONE" : role.fieldAudience, permissions: role.permissions, editable: true });
  }

  return (
    <div className={styles.layout}>
      <section className={styles.list} aria-labelledby="roles-heading">
        <h2 id="roles-heading" className={styles.heading}>Roles</h2>
        <Input aria-label="Search roles" placeholder="Search roles" value={query} onChange={(e) => setQuery(e.target.value)} />
        {canManage && (
          <div className={styles.newRow}>
            <Button onClick={() => startNew()}>New role</Button>
            <Select aria-label="Start from a template" value="" onChange={(e) => startNew(templates.find((t) => t.key === e.target.value))}>
              <option value="">From template…</option>
              {templates.map((t) => <option key={t.key} value={t.key}>{t.name}</option>)}
            </Select>
          </div>
        )}
        <ul className={styles.roles}>
          {visible.map((role) => (
            <li key={role.id}>
              <button type="button" className={[styles.roleButton, selected === role.id ? styles.active : ""].join(" ")} onClick={() => { setMessage(""); setSelected(role.id); }}>
                <span className={styles.roleName}>{formatEnumLabel(role.name)}</span>
                <span className={styles.roleMeta}>
                  {role.isSystem ? "System" : role.siteName ? role.siteName : "Company-wide"} · {role.userCount} user{role.userCount === 1 ? "" : "s"}
                  {!role.isActive && " · Archived"}
                </span>
              </button>
            </li>
          ))}
        </ul>
      </section>
      <section className={styles.editor} aria-live="polite">
        {message && <p className={styles.message} role="status">{message}</p>}
        {draft ? (
          <RoleEditor
            key={`${draft.id ?? "new"}:${draft.revision}:${draft.templateKey ?? ""}:${draft.name}`}
            draft={draft}
            catalog={catalog}
            canManage={canManage}
            onDuplicate={() => duplicate(draft)}
            onSaved={(text, id) => { setMessage(text); if (id) setSelected(id); reload(); }}
            onError={setMessage}
          />
        ) : (
          <p className={styles.muted}>Select a role to see its permissions, the people who have it and its history{canManage ? ", or create a new one" : ""}.</p>
        )}
      </section>
    </div>
  );
}

function RoleEditor({ draft, catalog, canManage, onDuplicate, onSaved, onError }) {
  const editable = canManage && (draft.id === null || draft.editable);
  const [form, setForm] = useState({ name: draft.name, description: draft.description, fieldAudience: draft.fieldAudience });
  const [selected, setSelected] = useState(() => new Set(draft.permissions));
  const [filter, setFilter] = useState("");
  const [saving, setSaving] = useState(false);
  const [preview, setPreview] = useState(null);

  const groups = useMemo(() => catalog.map((group) => ({
    ...group,
    permissions: group.permissions.filter((p) => !filter || `${p.label} ${p.help} ${p.code}`.toLowerCase().includes(filter.toLowerCase())),
  })).filter((group) => group.permissions.length), [catalog, filter]);

  function toggle(code, on) {
    setSelected((previous) => {
      const next = new Set(previous);
      if (on) next.add(code);
      else next.delete(code);
      return next;
    });
  }

  async function save(event) {
    event.preventDefault();
    setSaving(true);
    try {
      const body = { ...form, permissions: [...selected].sort() };
      if (draft.id) {
        await apiClient.put(`/roles/${draft.id}`, { ...body, revision: draft.revision });
        onSaved("Role saved.", draft.id);
      } else {
        const response = await apiClient.post("/roles", { ...body, ...(draft.templateKey ? { templateKey: draft.templateKey } : {}) });
        onSaved("Role created.", response.data.id);
      }
    } catch (e) {
      onError(e.message);
    } finally {
      setSaving(false);
    }
  }

  async function archive(archived) {
    try {
      await apiClient.post(`/roles/${draft.id}/${archived ? "archive" : "restore"}`);
      onSaved(archived ? "Role archived." : "Role restored.", draft.id);
    } catch (e) {
      onError(e.message);
    }
  }

  async function previewFor(userId) {
    if (!userId) return setPreview(null);
    try {
      const response = await apiClient.post("/roles/preview", { permissions: [...selected], userId });
      setPreview(response.data);
    } catch (e) {
      onError(e.message);
    }
  }

  return (
    <form onSubmit={save} className={styles.form}>
      <div className={styles.titleLine}>
        <h2 className={styles.heading}>{draft.id ? formatEnumLabel(draft.name) : "New role"}</h2>
        {draft.isSystem && <StatusBadge tone="neutral" label="System role" />}
        {draft.isProtected && <StatusBadge tone="warning" label="Protected" />}
        {draft.id && !draft.isActive && <StatusBadge tone="danger" label="Archived" />}
      </div>
      {draft.isSystem && <p className={styles.muted}>System roles are read-only. Duplicate one to create a customised version.</p>}
      <FormField label="Role name" htmlFor="role-name" required>
        <Input id="role-name" value={form.name} disabled={!editable} maxLength={60} onChange={(e) => setForm({ ...form, name: e.target.value })} />
      </FormField>
      <FormField label="Description" htmlFor="role-description">
        <Textarea id="role-description" value={form.description} disabled={!editable} maxLength={500} onChange={(e) => setForm({ ...form, description: e.target.value })} />
      </FormField>
      <FormField label="Employee field visibility" htmlFor="role-audience" hint="Which configurable employee profile fields people with this role can see.">
        <Select id="role-audience" value={form.fieldAudience} disabled={!editable} onChange={(e) => setForm({ ...form, fieldAudience: e.target.value })}>
          {Object.entries(AUDIENCE).filter(([key]) => key !== "ALL" || form.fieldAudience === "ALL").map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </Select>
      </FormField>

      <div className={styles.permissionsHeader}>
        <h3 className={styles.subheading}>Permissions ({selected.size})</h3>
        <Input aria-label="Search permissions" placeholder="Search permissions" value={filter} onChange={(e) => setFilter(e.target.value)} />
      </div>
      <p className={styles.muted}>Individual DENY overrides on a user always win over a role. Greyed-out permissions can't be granted by you; the reason is shown.</p>
      {groups.map((group) => {
        const grantable = group.permissions.filter((p) => p.grantable);
        const allOn = grantable.length > 0 && grantable.every((p) => selected.has(p.code));
        const count = group.permissions.filter((p) => selected.has(p.code)).length;
        return (
          <details key={group.moduleId} className={styles.group} open={Boolean(filter) || count > 0}>
            <summary>
              <span>{group.moduleName}</span>
              <span className={styles.muted}>{count} of {group.permissions.length}</span>
            </summary>
            {editable && grantable.length > 0 && (
              <label className={styles.selectAll}>
                <input type="checkbox" checked={allOn} onChange={(e) => grantable.forEach((p) => toggle(p.code, e.target.checked))} />
                Select all I can grant in {group.moduleName}
              </label>
            )}
            <ul className={styles.permissionList}>
              {group.permissions.map((p) => (
                <li key={p.code}>
                  <label className={styles.permission}>
                    <input
                      type="checkbox"
                      checked={selected.has(p.code)}
                      disabled={!editable || (!p.grantable && !selected.has(p.code))}
                      onChange={(e) => toggle(p.code, e.target.checked)}
                    />
                    <span>
                      <span className={styles.permissionLabel}>{p.label}</span>
                      {p.protected && <span className={styles.tag}>Protected</span>}
                      {p.help && <span className={styles.help}>{p.help}</span>}
                      {!p.grantable && <span className={styles.reason}>{p.reason}</span>}
                    </span>
                  </label>
                </li>
              ))}
            </ul>
          </details>
        );
      })}

      <div className={styles.actions}>
        {editable && <Button type="submit" loading={saving} disabled={form.name.trim().length < 2}>{draft.id ? "Save role" : "Create role"}</Button>}
        {canManage && draft.id && draft.duplicable && <Button variant="secondary" onClick={onDuplicate}>Duplicate</Button>}
        {editable && draft.id && (draft.isActive
          ? <Button variant="danger" onClick={() => archive(true)}>Archive</Button>
          : <Button variant="secondary" onClick={() => archive(false)}>Restore</Button>)}
      </div>

      {draft.detail && (
        <>
          <h3 className={styles.subheading}>People with this role ({draft.detail.users.length})</h3>
          {draft.detail.users.length === 0 ? <p className={styles.muted}>Nobody has this role.</p> : (
            <>
              <ul className={styles.people}>
                {draft.detail.users.map((user) => <li key={user.id}>{user.fullName} · {user.siteName}{!user.isActive && " · inactive"}</li>)}
              </ul>
              <FormField label="Preview effective permissions for" htmlFor="role-preview">
                <Select id="role-preview" defaultValue="" onChange={(e) => previewFor(e.target.value)}>
                  <option value="">Choose a person…</option>
                  {draft.detail.users.map((user) => <option key={user.id} value={user.id}>{user.fullName}</option>)}
                </Select>
              </FormField>
              {preview && (
                <p className={styles.muted} role="status">
                  {preview.effective.length} effective permission(s).
                  {preview.denied.length > 0 && ` Removed by individual DENY: ${preview.denied.join(", ")}.`}
                  {preview.fromOverrides.length + preview.fromBundles.length > 0 && ` Also from individual grants or capability bundles: ${[...preview.fromOverrides, ...preview.fromBundles].join(", ")}.`}
                </p>
              )}
            </>
          )}
          <h3 className={styles.subheading}>History</h3>
          {draft.detail.history.length === 0 ? <p className={styles.muted}>No changes recorded (system roles change only through releases).</p> : (
            <ul className={styles.people}>
              {draft.detail.history.map((entry, index) => (
                <li key={index}>
                  {formatEnumLabel(entry.action.replace("ROLE_", ""))} by {entry.actor}, {new Date(entry.created_at).toLocaleString()}
                  {entry.metadata.added?.length > 0 && ` · added ${entry.metadata.added.join(", ")}`}
                  {entry.metadata.removed?.length > 0 && ` · removed ${entry.metadata.removed.join(", ")}`}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </form>
  );
}
