import { useEffect, useState } from "react";
import { dashboardApi } from "../../core/dashboard/api.js";
import { Button } from "../../shared/components/Button.jsx";
import { LoadingState } from "../../shared/components/StatePanel.jsx";
import styles from "./CmsPage.module.css";

// Application-wide dashboard defaults (dashboard.configure). Turning an
// optional widget off hides it for everyone; it never grants data access,
// and required notices can't be turned off.
export function DashboardSettingsPanel() {
  const [s, setS] = useState(null);
  const [message, setMessage] = useState(null);
  useEffect(() => { dashboardApi.settings().then((r) => setS(r.data)).catch((e) => setMessage({ error: e.message })); }, []);
  if (!s) return message?.error ? <p role="alert">{message.error}</p> : <LoadingState />;
  const off = new Set(s.disabledWidgets);
  async function save() {
    setMessage(null);
    try {
      const r = await dashboardApi.saveSettings({ defaultPeriod: s.defaultPeriod, disabledWidgets: [...off], revision: s.revision });
      setS(r.data);
      setMessage({ ok: "Saved. Changes apply the next time people open their homepage." });
    } catch (e) {
      setMessage({ error: e.message });
    }
  }
  return (
    <section className={styles.panel}>
      <h2>Dashboards</h2>
      <p>Choose the default reporting period and which optional homepage sections are available to everyone. People still only see sections their own permissions allow. "Needs your attention" and security notices always stay.</p>
      <label>Default reporting period{" "}
        <select value={s.defaultPeriod} onChange={(e) => setS({ ...s, defaultPeriod: e.target.value })}>
          <option value="TODAY">Today</option><option value="7D">Last 7 days</option><option value="30D">Last 30 days</option><option value="90D">Last 90 days</option>
        </select>
      </label>
      <fieldset>
        <legend>Optional sections</legend>
        {s.optionalWidgets.map((w) => (
          <p key={w.id}><label><input type="checkbox" checked={!off.has(w.id)} onChange={(e) => {
            const next = new Set(off);
            if (e.target.checked) next.delete(w.id); else next.add(w.id);
            setS({ ...s, disabledWidgets: [...next] });
          }} /> {w.title}</label></p>
        ))}
      </fieldset>
      {message?.ok && <p role="status">{message.ok}</p>}
      {message?.error && <p role="alert">{message.error}</p>}
      <Button onClick={save}>Save</Button>
    </section>
  );
}
