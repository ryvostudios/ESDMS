import { useCallback, useEffect, useState } from "react";
import { apiClient } from "../../core/api/client.js";
import { useAuth } from "../../core/auth/AuthContext.jsx";
import { Button } from "../../shared/components/Button.jsx";
import { FormField, Input, Select } from "../../shared/components/FormField.jsx";
import { ErrorState, LoadingState } from "../../shared/components/StatePanel.jsx";
import { formatDateTime } from "../../shared/utilities/datetime.js";
import { downloadBlob } from "../../shared/utilities/download.js";
import styles from "../notifications/Notifications.module.css";
import local from "./BackupPanel.module.css";

// Backup & Recovery (backup.*). Metadata only: the server never returns
// database credentials, recovery keys, cloud tokens or backup contents.
// Restores run offline with the custodian's key (docs/v2/BACKUP.md §8).
const KIND = { FULL: "Full recovery backup", DATABASE_ONLY: "Database-only backup", ARCHIVE: "Management archive" };
const STATUS = { QUEUED: "Queued", RUNNING: "Running", UPLOADING: "Uploading", VERIFYING: "Verifying", COMPLETED: "Completed", PARTIAL: "Incomplete", FAILED: "Failed", VERIFICATION_FAILED: "Not verified", CANCELLED: "Cancelled" };
const PROVIDER = { local: "Local folder (development)", dropbox: "Dropbox", google_drive: "Google Drive", onedrive: "OneDrive" };
const JOB = { "backup.full": "Weekly full recovery backup", "backup.database": "Daily database backup", "backup.archive": "Management archive", "backup.overdue-check": "Overdue backup check" };
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const SIZE = (b) => (b === null || b === undefined ? "" : b < 1048576 ? `${Math.max(1, Math.round(b / 1024))} KB` : `${(b / 1048576).toFixed(1)} MB`);
const api = {
  overview: () => apiClient.get("/backup"),
  scope: () => apiClient.get("/backup/archive-scope"),
  retention: () => apiClient.get("/backup/retention"),
};

export function BackupPanel() {
  const { hasPermission: can } = useAuth();
  const [data, setData] = useState(null);
  const [scope, setScope] = useState(null);
  const [error, setError] = useState(null);
  const [message, setMessage] = useState("");
  const [plan, setPlan] = useState(null);
  const load = useCallback(() => {
    setError(null);
    return Promise.all([api.overview(), can("backup.configure") ? api.scope() : Promise.resolve(null)])
      .then(([o, s]) => { setData(o.data); setScope(s?.data ?? null); })
      .catch((e) => setError(e.message));
  }, [can]);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, [load]);
  const act = (fn, done) => Promise.resolve().then(fn).then((r) => { setMessage(typeof done === "function" ? done(r) : done); return load(); }).catch((e) => setMessage(e.message));

  if (error) return <ErrorState message={error} onRetry={load} />;
  if (!data) return <LoadingState />;
  return (
    <div className={styles.page}>
      {message && <p role="status" className={styles.notice}>{message}</p>}
      <StatusCard data={data} />
      {can("backup.run") && (
        <section className={styles.card} aria-labelledby="bk-run">
          <h2 id="bk-run" className={styles.cardTitle}>Back up now</h2>
          <p className={styles.meta}>The backup worker picks this up on its next run. Only one backup of each kind can be queued at a time.</p>
          <div className={styles.actions}>{Object.entries(KIND).map(([k, label]) => (
            <Button key={k} variant={k === "FULL" ? "primary" : "secondary"} onClick={() => act(() => apiClient.post("/backup/runs", { kind: k }), `${label} queued.`)}>{label}</Button>
          ))}</div>
        </section>
      )}
      <Destinations data={data} can={can} act={act} />
      <Schedules data={data} can={can} act={act} />
      <History data={data} can={can} act={act} setMessage={setMessage} />
      {can("backup.retention.manage") && (
        <section className={styles.card} aria-labelledby="bk-retention">
          <h2 id="bk-retention" className={styles.cardTitle}>Retention</h2>
          <p className={styles.meta}>Backups older than {data.settings.retentionDays} days are removed, except the newest {data.settings.minVerifiedPoints} verified full backup(s). Only ESDMS backup folders are ever deleted.</p>
          <div className={styles.actions}><Button variant="secondary" onClick={() => api.retention().then((r) => setPlan(r.data)).catch((e) => setMessage(e.message))}>Preview</Button></div>
          {plan && <>
            {plan.delete.length === 0 ? <p className={styles.empty}>Nothing to remove.</p> : (
              <ul className={styles.list}>{plan.delete.map((d) => <li key={`${d.runId}:${d.destination}`} className={`${styles.item} ${local.wrap}`}><div className={styles.itemBody}><p className={styles.itemTitle}>{KIND[d.kind]} · {formatDateTime(d.createdAt)}</p><p className={styles.meta}>Would be removed from {d.destination}</p></div></li>)}</ul>
            )}
            {plan.kept.map((k) => <p key={`${k.runId}:${k.destination}`} className={styles.meta}>Kept: {KIND[k.kind]} of {formatDateTime(k.createdAt)} — {k.reason}</p>)}
            {plan.delete.length > 0 && <div className={styles.actions}><Button variant="danger" onClick={() => act(() => apiClient.post("/backup/retention/apply"), (r) => `Removed ${r.data.deleted}; ${r.data.failed} failed.`).then(() => setPlan(null))}>Remove {plan.delete.length} old backup(s)</Button></div>}
          </>}
        </section>
      )}
      {can("backup.configure") && <Settings data={data} scope={scope} act={act} />}
    </div>
  );
}

function StatusCard({ data }) {
  const tile = (label, value, hint) => <div className={local.tile}><span className={local.tileLabel}>{label}</span><span className={local.tileValue}>{value}</span>{hint && <span className={styles.meta}>{hint}</span>}</div>;
  return (
    <section className={styles.card} aria-labelledby="bk-status">
      <h2 id="bk-status" className={styles.cardTitle}>Recovery status</h2>
      <div className={local.tiles}>
        {tile("Last verified full backup", data.lastVerified ? formatDateTime(data.lastVerified) : "None yet", data.ageDays !== null ? `${data.ageDays} day(s) ago` : null)}
        {tile("Last restore test", data.lastRestoreTest ? formatDateTime(data.lastRestoreTest) : "Never")}
        {tile("Next full backup", data.nextFull ? formatDateTime(data.nextFull) : "Not scheduled")}
        {tile("Last management archive", data.lastArchive ? formatDateTime(data.lastArchive) : "None yet")}
      </div>
      {data.warnings.map((w) => <p key={w} className={styles.warning}>{w}</p>)}
      <p className={styles.meta}>A backup counts as verified once its copy at a destination matches what was written. Recovery is only proven by a restore test.</p>
    </section>
  );
}

function Destinations({ data, can, act }) {
  const manage = can("backup.destinations.manage");
  const [form, setForm] = useState({ provider: "dropbox", label: "", folder: "ESDMS-Backups", role: "PRIMARY" });
  return (
    <section className={styles.card} aria-labelledby="bk-dest">
      <h2 id="bk-dest" className={styles.cardTitle}>Destinations</h2>
      <p className={styles.meta}>Backups are encrypted before they leave the server. Cloud accounts are connected under Integrations → Cloud Storage; a backup destination never creates sharing links.</p>
      {data.destinations.length === 0 ? <p className={styles.empty}>No destination yet.</p> : (
        <ul className={styles.list}>{data.destinations.map((d) => (
          <li key={d.id} className={`${styles.item} ${local.wrap}`}>
            <div className={styles.itemBody}>
              <p className={styles.itemTitle}>{d.label} · {PROVIDER[d.provider]} · {d.role === "PRIMARY" ? "Primary" : "Secondary"}{d.enabled ? "" : " · Off"}</p>
              <p className={styles.meta}>Folder {d.folder} · {d.status === "CONFIGURED" ? "Working" : d.status === "DISCONNECTED" ? "Needs reconnecting" : "Error"}{d.lastSuccessAt ? ` · last backup ${formatDateTime(d.lastSuccessAt)}` : ""}{d.lastError ? ` · ${d.lastError}` : ""}</p>
            </div>
            {manage && <div className={styles.actions}>
              <Button variant="secondary" onClick={() => act(() => apiClient.post(`/backup/destinations/${d.id}/test`), (r) => (r.data.ok ? "The destination is reachable." : r.data.error))}>Test</Button>
              <Button variant="secondary" onClick={() => act(() => apiClient.patch(`/backup/destinations/${d.id}`, { enabled: !d.enabled, revision: d.revision }), d.enabled ? "Turned off." : "Turned on.")}>{d.enabled ? "Turn off" : "Turn on"}</Button>
              <Button variant="secondary" onClick={() => act(() => apiClient.post(`/backup/destinations/${d.id}/remove`), "Removed. Backups already there were kept.")}>Remove</Button>
            </div>}
          </li>
        ))}</ul>
      )}
      {manage && (
        <form className={local.grid} onSubmit={(e) => { e.preventDefault(); act(() => apiClient.post("/backup/destinations", form), "Destination added. Test it before relying on it."); }}>
          <FormField label="Provider" htmlFor="bk-provider"><Select id="bk-provider" value={form.provider} onChange={(e) => setForm({ ...form, provider: e.target.value })}>
            {Object.entries(PROVIDER).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></FormField>
          <FormField label="Name" htmlFor="bk-label" required><Input id="bk-label" value={form.label} maxLength={80} required onChange={(e) => setForm({ ...form, label: e.target.value })} /></FormField>
          <FormField label="Folder" htmlFor="bk-folder" hint="Created if missing. Use a folder only ESDMS writes to."><Input id="bk-folder" value={form.folder} maxLength={200} required onChange={(e) => setForm({ ...form, folder: e.target.value })} /></FormField>
          <FormField label="Role" htmlFor="bk-role"><Select id="bk-role" value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })}><option value="PRIMARY">Primary</option><option value="SECONDARY">Secondary</option></Select></FormField>
          <div className={styles.actions}><Button type="submit">Add destination</Button></div>
        </form>
      )}
    </section>
  );
}

function Schedules({ data, can, act }) {
  const [edits, setEdits] = useState({});
  const edit = (s) => edits[s.job] ?? s;
  const set = (s, patch) => setEdits({ ...edits, [s.job]: { ...edit(s), ...patch } });
  const configure = can("backup.configure");
  return (
    <section className={styles.card} aria-labelledby="bk-sched">
      <h2 id="bk-sched" className={styles.cardTitle}>Schedule</h2>
      <p className={styles.meta}>Schedules run only when an external scheduler calls ESDMS (docs/v2/BACKUP.md §7). They start switched off and are never switched on automatically.</p>
      <ul className={styles.list}>{data.schedules.map((s) => {
        const e = edit(s);
        return (
          <li key={s.job} className={`${styles.item} ${local.wrap}`}>
            <div className={styles.itemBody}>
              <p className={styles.itemTitle}>{JOB[s.job] ?? s.job} · {s.enabled ? "On" : "Off"}</p>
              <p className={styles.meta}>{s.cadence === "WEEKLY" ? `${DAYS[s.weekday]}s at ${s.localTime}` : s.cadence === "DAILY" ? `Daily at ${s.localTime}` : `Every ${s.intervalMinutes} minutes`} ({s.timezone}){s.enabled && s.nextDueAt ? ` · next ${formatDateTime(s.nextDueAt)}` : ""}{s.lastStatus ? ` · last ${s.lastStatus.toLowerCase()}` : ""}{s.failures ? ` · ${s.failures} failure(s) in a row` : ""}</p>
              {configure && <div className={local.inline}>
                <label className={local.toggle}><input type="checkbox" className={styles.check} checked={e.enabled} onChange={() => set(s, { enabled: !e.enabled })} /> On</label>
                {s.cadence === "WEEKLY" && <Select aria-label={`${JOB[s.job] ?? s.job} day`} value={e.weekday} onChange={(ev) => set(s, { weekday: Number(ev.target.value) })}>{DAYS.map((d, i) => <option key={d} value={i}>{d}</option>)}</Select>}
                {s.cadence !== "INTERVAL" && <Input type="time" aria-label={`${JOB[s.job] ?? s.job} time`} value={e.localTime ?? ""} onChange={(ev) => set(s, { localTime: ev.target.value })} />}
                <Button variant="secondary" disabled={!edits[s.job]} onClick={() => act(() => apiClient.put(`/backup/schedules/${s.job}`, { enabled: e.enabled, cadence: s.cadence, weekday: e.weekday, localTime: e.localTime, intervalMinutes: s.intervalMinutes, timezone: s.timezone, revision: s.revision }), "Schedule saved.").then(() => setEdits({ ...edits, [s.job]: undefined }))}>Save</Button>
              </div>}
            </div>
          </li>
        );
      })}</ul>
    </section>
  );
}

function History({ data, can, act, setMessage }) {
  const download = (r) => apiClient.getBlob(`/backup/runs/${r.id}/download`).then((b) => downloadBlob(b, `esdms-${r.kind.toLowerCase()}-${r.id.slice(0, 8)}.zip`)).catch((e) => setMessage(e.message));
  return (
    <section className={styles.card} aria-labelledby="bk-history">
      <h2 id="bk-history" className={styles.cardTitle}>Backup history</h2>
      {data.runs.length === 0 ? <p className={styles.empty}>No backups yet.</p> : (
        <ul className={styles.list}>{data.runs.map((r) => (
          <li key={r.id} className={`${styles.item} ${local.wrap}`}>
            <div className={styles.itemBody}>
              <p className={styles.itemTitle}>{r.kindLabel} · {STATUS[r.status] ?? r.status}{r.status === "COMPLETED" && r.verifiedAt ? " and verified" : ""}</p>
              <p className={styles.meta}>{formatDateTime(r.createdAt)}{r.sizeBytes ? ` · ${SIZE(r.sizeBytes)}` : ""}{r.kind === "FULL" && r.fileCount !== null ? ` · ${r.fileCount} file(s)` : ""}{r.filesMissing ? ` · ${r.filesMissing} missing` : ""}{r.restoreTestedAt ? ` · restore-tested ${formatDateTime(r.restoreTestedAt)}` : ""}</p>
              {r.kind === "DATABASE_ONLY" && <p className={styles.meta}>Database only: private files aren&apos;t included, so this alone can&apos;t fully restore ESDMS.</p>}
              {r.error && <p className={styles.meta}>{r.error}</p>}
              {r.uploads.map((u) => <p key={u.destination} className={styles.meta}>{u.destination}: {u.deletedAt ? "removed by retention" : u.status.toLowerCase()}{u.error ? ` — ${u.error}` : ""}</p>)}
            </div>
            <div className={styles.actions}>
              {can("backup.retry") && ["FAILED", "PARTIAL", "VERIFICATION_FAILED"].includes(r.status) && <Button variant="secondary" onClick={() => act(() => apiClient.post(`/backup/runs/${r.id}/retry`), "Queued again.")}>Retry</Button>}
              {can("backup.verify") && r.uploads.length > 0 && <Button variant="secondary" onClick={() => act(() => apiClient.post(`/backup/runs/${r.id}/verify`), "Verification queued.")}>Verify</Button>}
              {can(r.kind === "ARCHIVE" ? "backup.archive.download" : "backup.recovery.download") && r.uploads.some((u) => u.status === "VERIFIED" && !u.deletedAt) && <Button variant="secondary" onClick={() => download(r)}>Download (encrypted)</Button>}
            </div>
          </li>
        ))}</ul>
      )}
    </section>
  );
}

function Settings({ data, scope, act }) {
  const [s, setS] = useState({ retentionDays: data.settings.retentionDays, minVerifiedPoints: data.settings.minVerifiedPoints, notifyOnFailure: data.settings.notifyOnFailure, archiveMaxConfidentiality: data.settings.archiveMaxConfidentiality, archiveReports: data.settings.archiveReports });
  const [perms, setPerms] = useState(scope?.permissions ?? []);
  const [siteId, setSiteId] = useState(scope?.siteId ?? "");
  const picked = new Set(s.archiveReports.map((r) => r.id));
  const toggleReport = (id) => setS({ ...s, archiveReports: picked.has(id) ? s.archiveReports.filter((r) => r.id !== id) : [...s.archiveReports, { id, filters: {} }] });
  return (
    <section className={styles.card} aria-labelledby="bk-settings">
      <h2 id="bk-settings" className={styles.cardTitle}>Settings</h2>
      <div className={local.grid}>
        <FormField label="Keep backups for (days)" htmlFor="bk-days"><Input id="bk-days" type="number" min={7} max={3650} value={s.retentionDays} onChange={(e) => setS({ ...s, retentionDays: Number(e.target.value) })} /></FormField>
        <FormField label="Always keep this many verified full backups" htmlFor="bk-min"><Input id="bk-min" type="number" min={1} max={50} value={s.minVerifiedPoints} onChange={(e) => setS({ ...s, minVerifiedPoints: Number(e.target.value) })} /></FormField>
        <FormField label="Highest report level in the archive" htmlFor="bk-conf"><Select id="bk-conf" value={s.archiveMaxConfidentiality} onChange={(e) => setS({ ...s, archiveMaxConfidentiality: e.target.value })}>
          {["INTERNAL", "CONFIDENTIAL", "RESTRICTED"].map((c) => <option key={c} value={c}>{c[0] + c.slice(1).toLowerCase()}</option>)}</Select></FormField>
        <label className={local.toggle}><input type="checkbox" className={styles.check} checked={s.notifyOnFailure} onChange={() => setS({ ...s, notifyOnFailure: !s.notifyOnFailure })} /> Notify backup staff of failures</label>
      </div>
      {scope && <>
        <h3 className={styles.cardTitle}>Management archive reports</h3>
        <p className={styles.meta}>The archive is produced by a dedicated identity that can&apos;t sign in. It can only run reports it has been given permission for below.</p>
        <ul className={local.checks}>{scope.reports.map((r) => (
          <li key={r.id}><label className={local.toggle}><input type="checkbox" className={styles.check} checked={picked.has(r.id)} onChange={() => toggleReport(r.id)} /> {r.title} <span className={styles.badge}>{r.confidentiality.toLowerCase()}</span>{!r.available && <span className={styles.meta}> · needs {r.missing?.length ? r.missing.join(", ") : "permission"}</span>}</label></li>
        ))}</ul>
      </>}
      <div className={styles.actions}><Button onClick={() => act(() => apiClient.put("/backup/settings", { ...s, revision: data.settings.revision }), "Settings saved.")}>Save settings</Button></div>
      {scope && <>
        <h3 className={styles.cardTitle}>Archive identity scope</h3>
        <p className={styles.meta}>Read and export permissions only. It never inherits CEO or IT Manager authority, and approval, user or security permissions can&apos;t be given to it. Changing this asks you to confirm your password.</p>
        <FormField label="Site" htmlFor="bk-site"><Select id="bk-site" value={siteId} onChange={(e) => setSiteId(e.target.value)}>{scope.sites.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</Select></FormField>
        <ul className={local.checks}>{scope.allowed.map((p) => (
          <li key={p}><label className={local.toggle}><input type="checkbox" className={styles.check} checked={perms.includes(p)} onChange={() => setPerms(perms.includes(p) ? perms.filter((x) => x !== p) : [...perms, p])} /> {p}</label></li>
        ))}</ul>
        <div className={styles.actions}><Button variant="secondary" onClick={() => act(() => apiClient.put("/backup/archive-scope", { permissions: perms, siteId: siteId || null }), "Archive scope saved.")}>Save archive scope</Button></div>
      </>}
    </section>
  );
}
