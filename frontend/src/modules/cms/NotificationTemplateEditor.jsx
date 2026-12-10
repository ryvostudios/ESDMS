import { useEffect, useId, useState } from "react";
import { notificationsApi } from "../../core/api/notifications.js";
import { Button } from "../../shared/components/Button.jsx";
import { FormField, Input, Select, Textarea } from "../../shared/components/FormField.jsx";
import { ErrorState, LoadingState } from "../../shared/components/StatePanel.jsx";
import { formatDateTime } from "../../shared/utilities/datetime.js";
import styles from "../notifications/Notifications.module.css";

const api = notificationsApi.admin;
const DEFAULT = { title: null, summary: null };

export function NotificationTemplateEditor({ events }) {
  const [selected, setSelected] = useState("");
  return (
    <section className={styles.card} aria-labelledby="notification-template-heading">
      <h2 className={styles.cardTitle} id="notification-template-heading">Notification wording</h2>
      <FormField label="Notification event" htmlFor="notification-template-event">
        <Select id="notification-template-event" value={selected} onChange={(event) => setSelected(event.target.value)}>
          <option value="">Choose an event</option>
          {events.map(({ type, title, module }) => <option value={type} key={type}>{title} · {module}</option>)}
        </Select>
      </FormField>
      {selected && <Template key={selected} type={selected} />}
    </section>
  );
}

function Template({ type }) {
  const titleId = useId();
  const summaryId = useId();
  const [settings, setSettings] = useState(null);
  const [draft, setDraft] = useState(DEFAULT);
  const [preview, setPreview] = useState(null);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let active = true;
    api.template(type).then(({ data }) => {
      if (!active) return;
      setSettings(data);
      setDraft(data.template);
      setPreview(data.preview);
    }).catch((e) => { if (active) setError(e.message); });
    return () => { active = false; };
  }, [type]);

  async function perform(task) {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await task();
    } catch (e) {
      const details = Object.values(e.details?.fieldErrors ?? {}).flat();
      setError(details.length ? details.join(" ") : e.message);
    } finally {
      setBusy(false);
    }
  }

  const refreshPreview = async (value) => setPreview((await api.previewTemplate(type, value)).data);
  function save(event) {
    event.preventDefault();
    return perform(async () => {
      await api.saveTemplate(type, { revision: settings.revision, template: draft });
      const { data } = await api.template(type);
      setSettings(data);
      setDraft(data.template);
      setPreview(data.preview);
      setMessage("Notification wording saved.");
    });
  }

  if (!settings) return error ? <ErrorState message={error} /> : <LoadingState />;
  return (
    <>
      {settings.editable ? (
        <form onSubmit={save}>
          <p className={styles.meta}>Changes apply to new in-app notifications. Leave a field blank to use the default wording.</p>
          <ul>{Object.entries(settings.variables).map(([name, label]) => <li key={name}><code>{`{{${name}}}`}</code> · {label}</li>)}</ul>
          <FormField label="Title" htmlFor={titleId}>
            <Input id={titleId} value={draft.title ?? ""} maxLength={160}
              onChange={(event) => setDraft({ ...draft, title: event.target.value || null })} />
          </FormField>
          <FormField label="Summary" htmlFor={summaryId}>
            <Textarea id={summaryId} value={draft.summary ?? ""} maxLength={240} rows={2}
              onChange={(event) => setDraft({ ...draft, summary: event.target.value || null })} />
          </FormField>
          <div className={styles.actions}>
            <Button type="submit" loading={busy} disabled={JSON.stringify(draft) === JSON.stringify(settings.template)}>Save wording</Button>
            <Button variant="secondary" disabled={busy} onClick={() => perform(() => refreshPreview(draft))}>Preview wording</Button>
            <Button variant="secondary" disabled={busy} onClick={() => perform(async () => {
              setDraft(DEFAULT);
              await refreshPreview(DEFAULT);
            })}>Preview defaults</Button>
          </div>
        </form>
      ) : <p className={styles.meta}>This notice uses its standard wording.</p>}
      {error && <ErrorState message={error} />}
      {message && <p role="status">{message}</p>}
      {preview && <div aria-live="polite"><h3 className={styles.cardTitle}>Synthetic preview</h3><p>{preview.title}</p>{preview.summary && <p>{preview.summary}</p>}</div>}
      <details>
        <summary>Version history</summary>
        {!settings.history.length && <p>Default wording is in use.</p>}
        <ul>{settings.history.map((row) => (
          <li key={row.revision}>Revision {row.revision} · {row.actor || "Former administrator"} · {formatDateTime(row.createdAt)}
            {row.title && <p>{row.title}</p>}{row.summary && <p>{row.summary}</p>}
          </li>
        ))}</ul>
      </details>
    </>
  );
}
