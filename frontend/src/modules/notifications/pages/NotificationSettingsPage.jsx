import { useCallback, useEffect, useState } from "react";
import { notificationsApi } from "../../../core/api/notifications.js";
import { Button } from "../../../shared/components/Button.jsx";
import { ErrorState, LoadingState } from "../../../shared/components/StatePanel.jsx";
import { formatDateTime } from "../../../shared/utilities/datetime.js";
import { currentSubscription, enablePush, pushSupported, releaseThisDevice } from "../push.js";
import styles from "../Notifications.module.css";

const CHANNELS = [["IN_APP", "In the app"], ["PUSH", "Push"]];

// Personal notification settings. Switching something off never changes
// what you're allowed to see; required notices stay on.
export function NotificationSettingsPage() {
  const [prefs, setPrefs] = useState(null);
  const [push, setPush] = useState(null);
  const [changes, setChanges] = useState({});
  const [message, setMessage] = useState("");
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => {
    setError(null);
    return Promise.all([notificationsApi.preferences(), notificationsApi.pushConfig(), notificationsApi.devices(), currentSubscription()])
      .then(([p, c, d, sub]) => { setPrefs(p.data); setPush({ config: c.data, devices: d.data, thisDevice: Boolean(sub) }); setChanges({}); })
      .catch((e) => setError(e.message));
  }, []);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, [load]);

  const value = (key, channel, saved) => changes[`${key}|${channel}`] ?? saved;
  const toggle = (key, channel, saved) => setChanges((c) => ({ ...c, [`${key}|${channel}`]: !value(key, channel, saved) }));
  const run = async (fn, done) => {
    setBusy(true); setMessage("");
    try { await fn(); setMessage(done); await load(); } catch (e) { setMessage(e.message); } finally { setBusy(false); }
  };
  const save = () => run(() => notificationsApi.savePreferences(Object.entries(changes).map(([k, enabled]) => {
    const [key, channel] = k.split("|");
    return { key, channel, enabled };
  })), "Saved.");

  if (error) return <ErrorState message={error} onRetry={load} />;
  if (!prefs || !push) return <LoadingState />;
  const pushState = prefs.channels.find((c) => c.id === "PUSH").state;
  return (
    <div className={styles.page}>
      <div className={styles.header}>
        <div>
          <h1 className={styles.title}>Notification settings</h1>
          <p className={styles.subtitle}>Choose how you hear about things. Turning a notice off doesn&apos;t change what you can see or do.</p>
        </div>
      </div>

      <section className={styles.card} aria-labelledby="push-title">
        <h2 id="push-title" className={styles.cardTitle}>Push on this device</h2>
        {!push.config.configured ? <p className={styles.notice}>Push notifications aren&apos;t set up on this server yet. You&apos;ll still see everything in the app.</p>
          : !pushSupported() ? <p className={styles.notice}>This browser doesn&apos;t support push notifications. On iPhone and iPad, add ESDMS to your Home Screen first.</p>
            : push.thisDevice ? (
              <div className={styles.actions}><span>Push is on for this device.</span>
                <Button variant="secondary" loading={busy} onClick={() => run(releaseThisDevice, "Push turned off on this device.")}>Turn off on this device</Button></div>
            ) : (
              <div className={styles.actions}><span>Push shows a short, general notice (no details) on this device&apos;s lock screen.</span>
                <Button loading={busy} onClick={() => run(() => enablePush(push.config.publicKey), "Push turned on for this device. Choose below which notices use it.")}>Turn on push for this device</Button></div>
            )}
        {push.devices.length > 0 && (
          <ul className={styles.list} aria-label="Devices receiving push">
            {push.devices.map((d) => (
              <li key={d.id} className={styles.item}>
                <div className={styles.itemBody}><p className={styles.itemTitle}>{d.label}</p>
                  <p className={styles.meta}>Added {formatDateTime(d.createdAt)}{d.lastDeliveredAt ? ` · last delivered ${formatDateTime(d.lastDeliveredAt)}` : ""}</p></div>
                <Button variant="ghost" disabled={busy} onClick={() => run(() => notificationsApi.removeDevice(d.id), "Device removed.")}>Remove</Button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className={styles.card} aria-labelledby="types-title">
        <h2 id="types-title" className={styles.cardTitle}>What you hear about</h2>
        {pushState !== "AVAILABLE" && <p className={styles.meta}>Push choices take effect once push is on for at least one of your devices.</p>}
        <div className={styles.tableWrap}>
          <table className={styles.prefTable}>
            <thead><tr><th scope="col">Notice</th>{CHANNELS.map(([c, l]) => <th key={c} scope="col">{l}</th>)}</tr></thead>
            <tbody>
              {prefs.categories.filter((c) => c.events.length > 0).flatMap((cat) => [
                <tr key={cat.id}>
                  <th scope="row">{cat.label}</th>
                  {CHANNELS.map(([c, l]) => <td key={c}><input type="checkbox" className={styles.check} aria-label={`${cat.label}: ${l}`} checked={value(`category:${cat.id}`, c, cat.channels[c])} onChange={() => toggle(`category:${cat.id}`, c, cat.channels[c])} /></td>)}
                </tr>,
                ...cat.events.filter((e) => e.mandatory).map((e) => (
                  <tr key={`${cat.id}:${e.type}`} className={styles.sub}><td>{e.title}</td><td colSpan={2}>Always on (required)</td></tr>
                )),
              ])}
            </tbody>
          </table>
        </div>
        <div className={styles.actions}>
          <Button onClick={save} loading={busy} disabled={!Object.keys(changes).length}>Save changes</Button>
          {message && <p role="status" className={styles.meta}>{message}</p>}
        </div>
      </section>

      <section className={styles.card} aria-labelledby="other-title">
        <h2 id="other-title" className={styles.cardTitle}>Other channels</h2>
        <ul className={styles.list}>
          {prefs.channels.filter((c) => c.note).map((c) => <li key={c.id} className={styles.item}><div className={styles.itemBody}><p className={styles.itemTitle}>{c.label}</p><p className={styles.meta}>{c.note}</p></div></li>)}
          <li className={styles.item}><div className={styles.itemBody}><p className={styles.itemTitle}>Digests</p><p className={styles.meta}>{prefs.digest.note}</p></div></li>
        </ul>
      </section>
    </div>
  );
}
