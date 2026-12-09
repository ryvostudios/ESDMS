import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { useAuth } from "../../core/auth/AuthContext.jsx";
import { dashboardApi } from "../../core/dashboard/api.js";
import { LinksWidgetComponent, WIDGETS } from "../../core/dashboard/widget-registry.js";
import { WidgetFrame } from "../../core/dashboard/WidgetFrame.jsx";
import { Button } from "../../shared/components/Button.jsx";
import { Dialog } from "../../shared/components/Dialog.jsx";
import { ErrorState, LoadingState } from "../../shared/components/StatePanel.jsx";
import styles from "./Home.module.css";

const WIDE = new Set(["workforce_insights.summary", "attendance.sheet-today"]);

// Role-aware homepage. The server decides which widgets this user gets from
// their effective permissions, employee link and module states; personal
// layout only hides optional widgets or reorders them.
export function HomePage() {
  const { user } = useAuth();
  const [dash, setDash] = useState(null);
  const [error, setError] = useState(null);
  const [customizing, setCustomizing] = useState(false);
  const close = useCallback(() => setCustomizing(false), []);
  const load = useCallback(() => dashboardApi.get().then((r) => setDash(r.data)).catch((e) => setError(e.message)), []);
  useEffect(() => { load(); }, [load]);
  if (error) return <ErrorState message={error} onRetry={load} />;
  if (!dash) return <LoadingState message="Loading your workspace…" />;
  const visible = dash.widgets.filter((w) => !w.hidden);
  const hour = new Date().getHours();
  const greeting = hour < 12 ? "Good morning" : hour < 17 ? "Good afternoon" : "Good evening";
  return (
    <div className={styles.page}>
      <header className={styles.welcome}>
        <div>
          <h1 className={styles.hello}>{greeting}{user?.fullName ? `, ${user.fullName.split(" ")[0]}` : ""}</h1>
          <p className={styles.sub}>{new Date().toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long", year: "numeric" })}</p>
        </div>
        <Button variant="secondary" onClick={() => setCustomizing(true)}>Customize</Button>
      </header>
      {dash.quickActions.length > 0 && (
        <nav className={styles.quick} aria-label="Quick actions">
          {dash.quickActions.map((a) => <Link key={a.to} to={a.to} className={[styles.quickLink, a.primary ? styles.quickPrimary : ""].join(" ")}>{a.label}</Link>)}
        </nav>
      )}
      <div className={styles.grid}>
        {visible.map((w) => {
          const Widget = WIDGETS[w.id] ?? LinksWidgetComponent;
          return (
            <div key={w.id} className={WIDE.has(w.id) ? styles.wide : undefined}>
              <WidgetFrame widget={w}><Widget widget={w} /></WidgetFrame>
            </div>
          );
        })}
      </div>
      {visible.length === 0 && <p className={styles.meta}>Nothing to show yet. Use the menu to open your modules.</p>}
      {customizing && <Customize dash={dash} onClose={close} onSaved={(d) => setDash(d)} />}
    </div>
  );
}

function Customize({ dash, onClose, onSaved }) {
  const [order, setOrder] = useState(dash.widgets.filter((w) => w.optional).map((w) => w.id));
  const [hidden, setHidden] = useState(new Set(dash.preferences.hiddenWidgets));
  const [period, setPeriod] = useState(dash.preferences.defaultPeriod ?? "TODAY");
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const title = Object.fromEntries(dash.widgets.map((w) => [w.id, w.title]));
  const moveBy = (i, d) => setOrder((o) => { const n = [...o]; const j = i + d; if (j < 0 || j >= n.length) return o; [n[i], n[j]] = [n[j], n[i]]; return n; });
  async function save() {
    setBusy(true);
    setError(null);
    try {
      const r = await dashboardApi.savePreferences({ hiddenWidgets: [...hidden], widgetOrder: order, defaultPeriod: period, savedFilters: dash.preferences.savedFilters ?? {}, revision: dash.preferences.revision });
      onSaved(r.data);
      onClose();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog open onClose={onClose} title="Customize your homepage" labelledBy="customize-title">
      <div className={styles.customize}>
        <p className={styles.meta}>Show, hide and reorder optional sections. "Needs your attention" and other required notices always stay. This never changes what you're allowed to see.</p>
        <ul style={{ listStyle: "none", margin: 0, padding: 0 }}>
          {order.map((id, i) => (
            <li key={id} className={styles.row}>
              <label><input type="checkbox" checked={!hidden.has(id)} onChange={(e) => setHidden((h) => { const n = new Set(h); if (e.target.checked) n.delete(id); else n.add(id); return n; })} /> {title[id]}</label>
              <span className={styles.rowActions}>
                <button type="button" className={styles.small} onClick={() => moveBy(i, -1)} disabled={i === 0} aria-label={`Move ${title[id]} up`}>↑</button>
                <button type="button" className={styles.small} onClick={() => moveBy(i, 1)} disabled={i === order.length - 1} aria-label={`Move ${title[id]} down`}>↓</button>
              </span>
            </li>
          ))}
        </ul>
        <label className={styles.row}>Default reporting period
          <select value={period} onChange={(e) => setPeriod(e.target.value)}><option value="TODAY">Today</option><option value="7D">Last 7 days</option><option value="30D">Last 30 days</option><option value="90D">Last 90 days</option></select>
        </label>
        {error && <p className={styles.error} role="alert">{error}</p>}
        <div className={styles.rowActions} style={{ justifyContent: "flex-end" }}>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button loading={busy} onClick={save}>Save</Button>
        </div>
      </div>
    </Dialog>
  );
}
