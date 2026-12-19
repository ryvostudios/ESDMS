import { useEffect, useId, useState } from "react";
import { apiClient } from "../../core/api/client.js";
import { Button } from "../../shared/components/Button.jsx";
import { FormField, Input, Select } from "../../shared/components/FormField.jsx";
import { ErrorState, LoadingState } from "../../shared/components/StatePanel.jsx";
import { formatDateTime } from "../../shared/utilities/datetime.js";
import { downloadBlob } from "../../shared/utilities/download.js";
import styles from "./HelpEditor.module.css";

const ENDPOINT = "/cms/branding/document-templates";
const FIELDS = [
  ["title", "Display title", 70], ["headerText", "Header line", 120],
  ["contactLine", "Contact line", 110], ["footerText", "Footer line", 180],
];

export function DocumentTemplateEditor() {
  const [settings, setSettings] = useState(null);
  const [selected, setSelected] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    apiClient.get(ENDPOINT).then(({ data }) => {
      if (!active) return;
      if (!data?.types || !data.defaultTemplate || !Array.isArray(data.history)) throw new Error("Document templates are unavailable.");
      setSettings(data);
    }).catch((e) => { if (active) setError(e.message); });
    return () => { active = false; };
  }, []);

  if (!settings) return error ? <ErrorState message={error} /> : <LoadingState />;
  return (
    <section className={styles.panel} aria-labelledby="document-templates-heading">
      <h2 id="document-templates-heading">Official PDF templates</h2>
      <p>Templates apply to newly generated PDFs. Previously issued files keep their original content.</p>
      {selected === "demand_list" && <p>The Material Demand List is a working list, not an issued document: it is generated on each download, so every download, including older demands, uses the current template.</p>}
      <FormField label="Document type" htmlFor="official-document-type">
        <Select id="official-document-type" value={selected} onChange={(event) => setSelected(event.target.value)}>
          <option value="">Choose a document type</option>
          {Object.entries(settings.types).map(([id, { title }]) => <option value={id} key={id}>{title}</option>)}
        </Select>
      </FormField>
      {selected && <TemplateForm key={selected} id={selected} settings={settings} setSettings={setSettings} />}
      <details>
        <summary>Template change history</summary>
        {!settings.history.length && <p>Default templates are in use.</p>}
        <ul>{settings.history.map(({ revision, actor, createdAt }) => (
          <li key={revision}>Revision {revision} · {actor} · {formatDateTime(createdAt)}</li>
        ))}</ul>
      </details>
    </section>
  );
}

function TemplateForm({ id, settings, setSettings }) {
  const prefix = useId();
  const [draft, setDraft] = useState(settings.value[id] ?? null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const visible = draft ?? settings.defaultTemplate;
  const patch = (property, value) => setDraft({ ...visible, [property]: value });

  async function perform(task) {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await task();
    } catch (e) {
      const messages = Object.values(e.details?.fieldErrors ?? {}).flat();
      setError(messages.length ? messages.join(" ") : e.message);
    } finally {
      setBusy(false);
    }
  }

  function preview() {
    return perform(async () => downloadBlob(await apiClient.postBlob(`${ENDPOINT}/${id}/preview`, draft), `${id}-synthetic-preview.pdf`));
  }

  function save(event) {
    event.preventDefault();
    return perform(async () => {
      const { data } = await apiClient.put(`${ENDPOINT}/${id}`, { revision: settings.revision, template: draft });
      setSettings((previous) => ({ ...previous, ...data }));
      setDraft(data.value[id] ?? null);
      setMessage("Template saved.");
      const { data: refreshed } = await apiClient.get(ENDPOINT);
      setSettings((previous) => ({ ...previous, history: refreshed.history }));
    });
  }

  return (
    <form onSubmit={save}>
      {FIELDS.map(([key, label, max]) => (
        <FormField key={key} label={label} htmlFor={`${prefix}-${key}`}>
          <Input id={`${prefix}-${key}`} maxLength={max} value={visible[key]} onChange={(event) => patch(key, event.target.value)} />
        </FormField>
      ))}
      {settings.types[id].signatures.map((role, index) => (
        <FormField key={role} label={`Additional signature label for ${role}`} htmlFor={`${prefix}-signature-${index}`}>
          <Input id={`${prefix}-signature-${index}`} maxLength={55} value={visible.signatureLabels[index] ?? ""}
            onChange={(event) => {
              const signatureLabels = settings.types[id].signatures.map((_, slot) => slot === index ? event.target.value : visible.signatureLabels[slot] ?? "");
              patch("signatureLabels", signatureLabels);
            }} />
        </FormField>
      ))}
      <FormField label="Header layout" htmlFor={`${prefix}-layout`}>
        <Select id={`${prefix}-layout`} value={visible.layout} onChange={(event) => patch("layout", event.target.value)}>
          <option value="STANDARD">Standard</option>
          <option value="COMPACT_HEADER">Compact</option>
        </Select>
      </FormField>
      <p><label><input type="checkbox" checked={visible.showLogo} onChange={(event) => patch("showLogo", event.target.checked)} /> Show company logo</label></p>
      <div className={styles.controls}>
        <Button type="submit" loading={busy} disabled={JSON.stringify(draft) === JSON.stringify(settings.value[id] ?? null)}>Save PDF template</Button>
        <Button variant="secondary" disabled={busy} onClick={preview}>Download synthetic preview</Button>
        <Button variant="secondary" disabled={busy} onClick={() => setDraft(null)}>Restore defaults</Button>
      </div>
      {error && <ErrorState message={error} />}
      {message && <p role="status">{message}</p>}
    </form>
  );
}
