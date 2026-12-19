import { useContext, useEffect, useState } from "react";
import { apiClient } from "../../core/api/client.js";
import { Button } from "../../shared/components/Button.jsx";
import { FormField, Input, Select } from "../../shared/components/FormField.jsx";
import { ErrorState, LoadingState } from "../../shared/components/StatePanel.jsx";
import { CompanyThemeContext, paletteProperties } from "./company-theme.js";
import styles from "./ThemeEditor.module.css";

const LABELS = { primary: "Primary brand color", secondary: "Secondary dark navigation color", accent: "Navigation accent color" };
const BACKGROUND_LABELS = ["Cool gray", "Soft white", "Warm white"];

export function ThemeEditor() {
  const applyPalette = useContext(CompanyThemeContext);
  const [data, setData] = useState(null);
  const [draft, setDraft] = useState(null);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let active = true;
    apiClient.get("/cms/branding/palette/editor").then(({ data: value }) => {
      if (!active) return;
      if (!value?.defaults || !Array.isArray(value.pageColors) || !Array.isArray(value.history)) {
        throw new Error("Theme settings are unavailable.");
      }
      setData(value);
      setDraft(value.value);
    }).catch((e) => { if (active) setError(e.message); });
    return () => { active = false; };
  }, []);

  async function save(event) {
    event.preventDefault();
    setError("");
    setMessage("");
    setSaving(true);
    try {
      const { data: saved } = await apiClient.put("/cms/branding/palette/editor", { revision: data.revision, value: draft });
      setData((current) => ({ ...current, ...saved }));
      setDraft(saved.value);
      applyPalette(saved.value);
      setMessage("Theme saved.");
      const { data: latest } = await apiClient.get("/cms/branding/palette/editor");
      setData((current) => ({ ...current, history: latest.history }));
    } catch (e) {
      const messages = e.details?.fieldErrors?.value;
      setError(messages?.length ? messages.join(" ") : e.message);
    } finally {
      setSaving(false);
    }
  }

  if (!data) return error ? <ErrorState message={error} /> : <LoadingState />;
  const colors = draft ?? data.defaults;
  const change = (key, value) => setDraft({ ...colors, [key]: value });
  return (
    <section className={styles.editor}>
      <h2>Company palette</h2>
      <form onSubmit={save}>
        <div className={styles.inputs}>
          {Object.entries(LABELS).map(([key, label]) => (
            <FormField key={key} label={label} htmlFor={`company-theme-${key}`}>
              <Input type="color" id={`company-theme-${key}`} value={colors[key]} onChange={(event) => change(key, event.target.value)} />
            </FormField>
          ))}
          <FormField label="Light page background" htmlFor="company-theme-background">
            <Select id="company-theme-background" value={colors.background} onChange={(event) => change("background", event.target.value)}>
              {data.pageColors.map((color, index) => <option value={color} key={color}>{BACKGROUND_LABELS[index]}</option>)}
            </Select>
          </FormField>
        </div>
        <section className={styles.preview} aria-label="Preview company palette" style={paletteProperties(colors)}>
          <div className={styles.previewNav}>Current menu item</div>
          <div className={styles.previewPage}>
            <span className={styles.previewAction}>Primary action</span>
            <span className={styles.previewWarning}>Review required</span>
          </div>
        </section>
        <div className={styles.controls}>
          <Button type="submit" loading={saving} disabled={JSON.stringify(draft) === JSON.stringify(data.value)}>Save theme</Button>
          <Button variant="secondary" disabled={saving} onClick={() => setDraft(null)}>Preview defaults</Button>
        </div>
      </form>
      {error && <ErrorState message={error} />}
      {message && <p role="status">{message}</p>}
      <details>
        <summary>Change history</summary>
        {data.history.length ? <ul>{data.history.map(({ revision, actor, createdAt }) => (
          <li key={revision}>Revision {revision} · {actor} · {new Date(createdAt).toLocaleString()}</li>
        ))}</ul> : <p>No changes yet.</p>}
      </details>
    </section>
  );
}
