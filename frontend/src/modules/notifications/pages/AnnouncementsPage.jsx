import { useCallback, useEffect, useState } from "react";
import { announcementsApi } from "../../../core/api/notifications.js";
import { useAuth } from "../../../core/auth/AuthContext.jsx";
import { Button } from "../../../shared/components/Button.jsx";
import { FormField, Input, Select, Textarea } from "../../../shared/components/FormField.jsx";
import { ErrorState, LoadingState } from "../../../shared/components/StatePanel.jsx";
import { formatDateTime } from "../../../shared/utilities/datetime.js";
import styles from "../Notifications.module.css";

const CATEGORY = { COMPANY: "Company announcement", TECHNICAL: "Technical notice" };
const PERMS = { COMPANY: "announcements.company.publish", TECHNICAL: "announcements.technical.publish" };
const iso = (local) => (local ? new Date(local).toISOString() : null);

// Text is shown as plain text (React escapes it); no HTML or markup.
function Announcement({ a }) {
  return (
    <article className={styles.card}>
      <p className={styles.meta}>{CATEGORY[a.category]} · {formatDateTime(a.publishAt)}{a.priority === "IMPORTANT" && <> · <span className={`${styles.badge} ${styles.high}`}>Important</span></>}</p>
      <h2 className={styles.cardTitle}>{a.title}</h2>
      <p className={styles.body}>{a.body}</p>
    </article>
  );
}

export function AnnouncementsPage() {
  const { hasPermission } = useAuth();
  const allowed = Object.keys(PERMS).filter((c) => hasPermission(PERMS[c]));
  const canPublish = allowed.length > 0;
  const [current, setCurrent] = useState(null);
  const [managed, setManaged] = useState(null);
  const [error, setError] = useState(null);
  const load = useCallback(() => {
    setError(null);
    return Promise.all([announcementsApi.current(), canPublish ? announcementsApi.manage() : Promise.resolve({ data: null })])
      .then(([c, m]) => { setCurrent(c.data); setManaged(m.data); })
      .catch((e) => setError(e.message));
  }, [canPublish]);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, [load]);

  return (
    <div className={styles.page}>
      <div className={styles.header}><h1 className={styles.title}>Announcements</h1></div>
      {error && <ErrorState message={error} onRetry={load} />}
      {!current && !error && <LoadingState />}
      {current && (current.length === 0 ? <p className={styles.empty}>No current announcements.</p> : current.map((a) => <Announcement key={a.id} a={a} />))}
      {canPublish && managed && <Manage allowed={allowed} items={managed} onChanged={load} />}
    </div>
  );
}

function Manage({ allowed, items, onChanged }) {
  const blank = { category: allowed[0], title: "", body: "", priority: "NORMAL", publishAt: "", expiresAt: "" };
  const [form, setForm] = useState(blank);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const run = async (fn, done) => {
    setBusy(true); setMessage("");
    try { await fn(); setMessage(done); await onChanged(); return true; } catch (e) { setMessage(e.message); return false; } finally { setBusy(false); }
  };
  const create = async (e) => {
    e.preventDefault();
    if (await run(() => announcementsApi.create({ ...form, publishAt: iso(form.publishAt), expiresAt: iso(form.expiresAt) }), "Draft saved. Publish it when it's ready.")) setForm(blank);
  };
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });

  return (
    <section className={styles.card} aria-labelledby="manage-title">
      <h2 id="manage-title" className={styles.cardTitle}>Publish announcements</h2>
      <p className={styles.meta}>Plain text only. Company announcements reach your site (company-wide for the CEO); publishing sends an in-app notice once. After publishing, the audience and time can&apos;t change.</p>
      <form className={styles.form} onSubmit={create}>
        {allowed.length > 1 && <FormField label="Type" htmlFor="ann-cat"><Select id="ann-cat" value={form.category} onChange={set("category")}>{allowed.map((c) => <option key={c} value={c}>{CATEGORY[c]}</option>)}</Select></FormField>}
        <FormField label="Title" htmlFor="ann-title" required><Input id="ann-title" value={form.title} onChange={set("title")} minLength={3} maxLength={150} required /></FormField>
        <FormField label="Message" htmlFor="ann-body" required><Textarea id="ann-body" value={form.body} onChange={set("body")} maxLength={4000} rows={5} required /></FormField>
        <FormField label="Priority" htmlFor="ann-pri"><Select id="ann-pri" value={form.priority} onChange={set("priority")}><option value="NORMAL">Normal</option><option value="IMPORTANT">Important</option></Select></FormField>
        <FormField label="Publish at (optional)" htmlFor="ann-at" hint="Leave empty to publish as soon as you press Publish."><Input id="ann-at" type="datetime-local" value={form.publishAt} onChange={set("publishAt")} /></FormField>
        <FormField label="Remove after (optional)" htmlFor="ann-exp"><Input id="ann-exp" type="datetime-local" value={form.expiresAt} onChange={set("expiresAt")} /></FormField>
        <div className={styles.actions}><Button type="submit" loading={busy}>Save draft</Button>{message && <p role="status" className={styles.meta}>{message}</p>}</div>
      </form>
      <h3 className={styles.cardTitle}>Yours to manage</h3>
      {items.length === 0 ? <p className={styles.empty}>Nothing yet.</p> : (
        <ul className={styles.list}>
          {items.map((a) => (
            <li key={a.id} className={styles.item}>
              <div className={styles.itemBody}>
                <p className={styles.itemTitle}>{a.title}</p>
                <p className={styles.meta}>{CATEGORY[a.category]} · {a.status === "PUBLISHED" ? (a.live ? "Live" : a.deliveredAt ? "Ended" : `Scheduled for ${formatDateTime(a.publishAt)}`) : a.status === "DRAFT" ? "Draft" : "Archived"}</p>
              </div>
              <div className={styles.actions}>
                {a.status === "DRAFT" && <Button disabled={busy} onClick={() => run(() => announcementsApi.publish(a.id, a.revision), "Published.")}>Publish</Button>}
                {a.status !== "ARCHIVED" && <Button variant="secondary" disabled={busy} onClick={() => run(() => announcementsApi.archive(a.id), "Archived.")}>Archive</Button>}
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
