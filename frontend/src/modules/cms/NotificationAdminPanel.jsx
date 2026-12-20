import { useCallback, useEffect, useState } from "react";
import { notificationsApi } from "../../core/api/notifications.js";
import { Button } from "../../shared/components/Button.jsx";
import { ErrorState, LoadingState } from "../../shared/components/StatePanel.jsx";
import { formatDateTime } from "../../shared/utilities/datetime.js";
import { NotificationTemplateEditor } from "./NotificationTemplateEditor.jsx";
import { ReasonActionDialog } from "../../shared/components/ReasonActionDialog.jsx";
import styles from "../notifications/Notifications.module.css";

const STATE = { CONFIGURED: "Configured", NOT_CONFIGURED: "Not configured", SIMULATED: "Simulated (nothing is sent)", NOT_AVAILABLE: "Not available" };
const api = notificationsApi.admin;

// Notification Management (notifications.manage). Metadata only: no
// actual messages, recipients' numbers or provider secrets.
export function NotificationAdminPanel() {
  const [voidTarget, setVoidTarget] = useState(null);
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [changes, setChanges] = useState({});
  const [message, setMessage] = useState("");
  const load = useCallback(() => {
    setError(null);
    return Promise.all([api.health(), api.catalog(), api.defaults(), api.failures(), api.jobs()])
      .then(([h, c, d, f, j]) => { setData({ health: h.data, catalog: c.data, defaults: d.data, failures: f.data, jobs: j.data }); setChanges({}); })
      .catch((e) => setError(e.message));
  }, []);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, [load]);
  const act = (fn, done) => fn().then(() => { setMessage(done); return load(); }).catch((e) => setMessage(e.message));

  if (error) return <ErrorState message={error} onRetry={load} />;
  if (!data) return <LoadingState />;
  const value = (key, saved) => changes[key] ?? saved;
  return (
    <div className={styles.page}>
      {message && <p role="status" className={styles.notice}>{message}</p>}
      <section className={styles.card} aria-labelledby="nm-providers">
        <h2 id="nm-providers" className={styles.cardTitle}>Delivery channels</h2>
        <ul className={styles.list}>
          {data.health.providers.map((p) => (
            <li key={p.channel} className={styles.item}><div className={styles.itemBody}>
              <p className={styles.itemTitle}>{p.channel.replace("_", "-")} · {STATE[p.state] ?? p.state}</p>
              <p className={styles.meta}>{p.verification}{p.activeDevices !== undefined ? ` · ${p.activeDevices} device(s) opted in` : ""}</p>
            </div></li>
          ))}
        </ul>
        <h3 className={styles.cardTitle}>Last 7 days</h3>
        {data.health.activity.length === 0 ? <p className={styles.empty}>No deliveries recorded.</p> : (
          <div className={styles.tableWrap}><table className={styles.prefTable}><thead><tr><th scope="col">Channel</th><th scope="col">Status</th><th scope="col">Count</th></tr></thead>
            <tbody>{data.health.activity.map((r) => <tr key={`${r.channel}:${r.status}`}><td>{r.channel}</td><td>{r.status}</td><td>{r.n}</td></tr>)}</tbody></table></div>
        )}
      </section>

      <section className={styles.card} aria-labelledby="nm-failures">
        <h2 id="nm-failures" className={styles.cardTitle}>Delivery problems</h2>
        <p className={styles.meta}>Only a definite failure can be retried. An uncertain WhatsApp delivery may already have arrived, so it is never resent from here. Void gives up on a delivery permanently; it is never sent afterwards.</p>
        <ReasonActionDialog
          open={Boolean(voidTarget)}
          onClose={() => setVoidTarget(null)}
          title="Void delivery"
          message="Stop trying to deliver this notification. It will never be sent afterwards. The in-app notice, if any, is unaffected."
          confirmLabel="Void delivery"
          minLength={5}
          onConfirm={async (reason) => { await api.voidDelivery(voidTarget.id, reason); setVoidTarget(null); await load(); }}
        />
        {data.failures.length === 0 ? <p className={styles.empty}>No failed or uncertain deliveries.</p> : (
          <ul className={styles.list}>
            {data.failures.map((f) => (
              <li key={f.id} className={styles.item}>
                <div className={styles.itemBody}><p className={styles.itemTitle}>{f.event_type} · {f.channel} · {f.status}</p>
                  <p className={styles.meta}>{formatDateTime(f.created_at)} · {f.attempts} attempt(s){f.last_error ? ` · ${f.last_error}` : ""}</p></div>
                {f.retryable && <Button variant="secondary" onClick={() => act(() => api.retry(f.id), "Queued again.")}>Retry</Button>}
                <Button variant="danger" onClick={() => setVoidTarget(f)}>Void</Button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className={styles.card} aria-labelledby="nm-defaults">
        <h2 id="nm-defaults" className={styles.cardTitle}>Company defaults</h2>
        <p className={styles.meta}>Used until a person makes their own choice. Required notices can&apos;t be turned off. Push is off by default and needs each person&apos;s opt-in on their device.</p>
        <div className={styles.tableWrap}><table className={styles.prefTable}>
          <thead><tr><th scope="col">Category</th><th scope="col">In the app</th><th scope="col">Push</th></tr></thead>
          <tbody>{data.defaults.categories.filter((c) => c.events.length).map((c) => (
            <tr key={c.id}><th scope="row">{c.label}</th>{["IN_APP", "PUSH"].map((ch) => {
              const key = `category:${c.id}|${ch}`;
              return <td key={ch}><input type="checkbox" className={styles.check} aria-label={`${c.label}: ${ch}`} checked={value(key, c.channels[ch])} onChange={() => setChanges({ ...changes, [key]: !value(key, c.channels[ch]) })} /></td>;
            })}</tr>
          ))}</tbody></table></div>
        <div className={styles.actions}><Button disabled={!Object.keys(changes).length} onClick={() => act(() => api.saveDefaults(Object.entries(changes).map(([k, enabled]) => {
          const [key, channel] = k.split("|");
          return { key, channel, enabled };
        })), "Defaults saved.")}>Save defaults</Button></div>
      </section>

      <section className={styles.card} aria-labelledby="nm-jobs">
        <h2 id="nm-jobs" className={styles.cardTitle}>Background jobs</h2>
        <p className={styles.meta}>Reminders run inside the server on a best-effort timer. Durable schedules are run by an external scheduler (see Backup &amp; Recovery); none is configured or verified in production yet.</p>
        {data.jobs.length === 0 ? <p className={styles.empty}>No runs recorded yet.</p> : (
          <div className={styles.tableWrap}><table className={styles.prefTable}><thead><tr><th scope="col">Job</th><th scope="col">Day</th><th scope="col">Status</th><th scope="col">Runs</th></tr></thead>
            <tbody>{data.jobs.slice(0, 30).map((j) => <tr key={`${j.job}:${j.run_key}`}><td>{j.job}</td><td>{j.run_key}</td><td>{j.status}</td><td>{j.attempts}</td></tr>)}</tbody></table></div>
        )}
      </section>

      <section className={styles.card} aria-labelledby="nm-catalog">
        <h2 id="nm-catalog" className={styles.cardTitle}>Notification catalog</h2>
        <p className={styles.meta}>Planned categories: {Object.values(data.catalog.plannedCategories).join(", ")}.</p>
        <div className={styles.tableWrap}><table className={styles.prefTable}><thead><tr><th scope="col">Notice</th><th scope="col">Module</th><th scope="col">Required</th></tr></thead>
          <tbody>{data.catalog.events.map((e) => <tr key={e.type}><td>{e.title}<br /><span className={styles.meta}>{e.type}</span></td><td>{e.module}</td><td>{e.mandatory ? "Yes" : ""}</td></tr>)}</tbody></table></div>
      </section>
      <NotificationTemplateEditor events={data.catalog.events} />
    </div>
  );
}
