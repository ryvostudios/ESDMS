import { useContext, useEffect, useState } from "react";
import { NavigationContext } from "../../app/layout/NavigationContext.js";
import { NavList } from "../../app/layout/NavList.jsx";
import { NAV_ITEMS } from "../../app/layout/navigation.js";
import { apiClient } from "../../core/api/client.js";
import { Button } from "../../shared/components/Button.jsx";
import { FormField, Input } from "../../shared/components/FormField.jsx";
import { ErrorState, LoadingState } from "../../shared/components/StatePanel.jsx";
import styles from "./NavigationEditor.module.css";

const items = new Map(NAV_ITEMS.map((item) => [item.to, item]));

export function NavigationEditor() {
  const { setEntries } = useContext(NavigationContext);
  const [settings, setSettings] = useState(null);
  const [draft, setDraft] = useState([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  useEffect(() => {
    let active = true;
    apiClient.get("/cms/navigation/editor").then(({ data }) => {
      if (!active) return;
      if (!Array.isArray(data?.entries) || !Array.isArray(data.paths) || !Array.isArray(data.history)) {
        throw new Error("Navigation settings are unavailable.");
      }
      setSettings(data);
      setDraft(data.entries);
    }).catch((e) => { if (active) setError(e.message); });
    return () => { active = false; };
  }, []);

  function allEntries() {
    const used = new Set(draft.map(({ path }) => path));
    return [...draft, ...NAV_ITEMS.filter(({ to }) => settings.paths.includes(to) && !used.has(to)).map(({ to }) => ({ path: to }))];
  }

  function move(index, offset) {
    const next = allEntries();
    [next[index], next[index + offset]] = [next[index + offset], next[index]];
    setDraft(next);
  }

  async function save(event) {
    event.preventDefault();
    setSaving(true);
    setError("");
    setMessage("");
    try {
      const { data } = await apiClient.put("/cms/navigation/editor", { revision: settings.revision, entries: draft });
      setDraft(data.entries);
      setEntries(data.entries);
      setSettings((current) => ({ ...current, ...data }));
      setMessage("Navigation saved.");
      const { data: refreshed } = await apiClient.get("/cms/navigation/editor");
      setSettings((current) => ({ ...current, history: refreshed.history }));
    } catch (e) {
      setError(e.message);
    } finally {
      setSaving(false);
    }
  }

  if (!settings) return error ? <ErrorState message={error} /> : <LoadingState />;
  const list = allEntries();
  return (
    <section className={styles.editor} aria-labelledby="navigation-editor-title">
      <h2 id="navigation-editor-title">Primary navigation</h2>
      <p>Change the menu order, labels and groups. Home, Help, Security and System Administration keep their standard entries.</p>
      <form onSubmit={save}>
        <ol className={styles.entries}>
          {list.map((entry, index) => {
            const name = items.get(entry.path)?.label ?? entry.path;
            const update = (changes) => setDraft(list.map((item) => item.path === entry.path ? { ...item, ...changes } : item));
            return (
              <li className={styles.entry} key={entry.path}>
                <strong>{name}</strong>
                <FormField label={`${name} label`} htmlFor={`nav-label-${entry.path}`}>
                  <Input id={`nav-label-${entry.path}`} value={entry.label ?? ""} placeholder={name} maxLength={48}
                    onChange={(event) => update({ label: event.target.value || undefined })} />
                </FormField>
                <FormField label={`${name} group`} htmlFor={`nav-group-${entry.path}`}>
                  <Input id={`nav-group-${entry.path}`} value={entry.group ?? ""} maxLength={48}
                    onChange={(event) => update({ group: event.target.value || undefined })} />
                </FormField>
                <label><input type="checkbox" checked={Boolean(entry.hidden)}
                  onChange={(event) => update({ hidden: event.target.checked })} /> Hide {name}</label>
                <div className={styles.controls}>
                  <Button variant="secondary" aria-label={`Move ${name} up`} disabled={index === 0} onClick={() => move(index, -1)}>↑</Button>
                  <Button variant="secondary" aria-label={`Move ${name} down`} disabled={index === list.length - 1} onClick={() => move(index, 1)}>↓</Button>
                </div>
              </li>
            );
          })}
        </ol>
        <div className={styles.controls}>
          <Button type="submit" loading={saving} disabled={JSON.stringify(draft) === JSON.stringify(settings.entries)}>Save navigation</Button>
          <Button variant="secondary" disabled={saving} onClick={() => setDraft([])}>Preview defaults</Button>
        </div>
      </form>
      {error && <ErrorState message={error} />}
      {message && <p role="status">{message}</p>}
      <details>
        <summary>Preview with your current permissions</summary>
        <div className={styles.preview}><NavList preview={draft} /></div>
      </details>
      <details>
        <summary>Change history</summary>
        {settings.history.length === 0 ? <p>No changes yet.</p> : (
          <ul>{settings.history.map(({ revision, actor, createdAt }) => (
            <li key={revision}>Revision {revision} · {actor} · {new Date(createdAt).toLocaleString()}</li>
          ))}</ul>
        )}
      </details>
    </section>
  );
}
