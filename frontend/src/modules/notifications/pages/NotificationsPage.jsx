import { useCallback, useEffect, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { notificationsApi } from "../../../core/api/notifications.js";
import { Button } from "../../../shared/components/Button.jsx";
import { FormField, Input, Select } from "../../../shared/components/FormField.jsx";
import { Pagination } from "../../../shared/components/Pagination.jsx";
import { ErrorState, LoadingState } from "../../../shared/components/StatePanel.jsx";
import { formatDateTime } from "../../../shared/utilities/datetime.js";
import styles from "../Notifications.module.css";

const PAGE_SIZE = 20;

// Notification center. A notification is information: reading it never
// completes or changes the work it points to (that happens in the module).
export function NotificationsPage() {
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const filters = { unread: params.get("unread") ?? undefined, category: params.get("category") ?? undefined, search: params.get("search") ?? undefined,
    from: params.get("from") ?? undefined, to: params.get("to") ?? undefined, page: Number(params.get("page") ?? 1) };
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [search, setSearch] = useState(filters.search ?? "");
  const key = params.toString();
  const load = useCallback(() => {
    setError(null);
    return notificationsApi.list({ ...Object.fromEntries(new URLSearchParams(key)), pageSize: PAGE_SIZE }).then(setData).catch((e) => setError(e.message));
  }, [key]);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, [load]);
  const update = (patch) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries({ page: undefined, ...patch })) (v ? next.set(k, String(v)) : next.delete(k));
    setParams(next, { replace: true });
  };
  const open = async (n) => {
    if (!n.read) await notificationsApi.markRead(n.id).catch(() => {});
    navigate(n.link);
  };
  const markRead = (n) => notificationsApi.markRead(n.id).then(load).catch((e) => setError(e.message));
  const markAll = () => notificationsApi.markAllRead(filters.category).then(load).catch((e) => setError(e.message));

  return (
    <div className={styles.page}>
      <div className={styles.header}>
        <div>
          <h1 className={styles.title}>Notifications</h1>
          {data && <p className={styles.subtitle}>{data.meta.unread} unread · <Link to="/settings/notifications">Notification settings</Link></p>}
        </div>
        <Button variant="secondary" onClick={markAll} disabled={!data?.meta.unread}>Mark all as read</Button>
      </div>
      <div className={styles.chips} role="group" aria-label="Show">
        {[["", "All"], ["true", "Unread"]].map(([v, label]) => (
          <button key={label} type="button" className={[styles.chip, (filters.unread ?? "") === v ? styles.chipActive : ""].join(" ")} aria-pressed={(filters.unread ?? "") === v} onClick={() => update({ unread: v })}>{label}</button>
        ))}
      </div>
      <form className={styles.filters} onSubmit={(e) => { e.preventDefault(); update({ search: search.trim() }); }}>
        <FormField label="Category" htmlFor="n-category">
          <Select id="n-category" value={filters.category ?? ""} onChange={(e) => update({ category: e.target.value })}>
            <option value="">All categories</option>
            {Object.entries(data?.meta.categories ?? {}).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
          </Select>
        </FormField>
        <FormField label="Search titles" htmlFor="n-search"><Input id="n-search" type="search" value={search} onChange={(e) => setSearch(e.target.value)} maxLength={80} /></FormField>
        <FormField label="From" htmlFor="n-from"><Input id="n-from" type="date" value={filters.from ?? ""} onChange={(e) => update({ from: e.target.value })} /></FormField>
        <FormField label="Until" htmlFor="n-to"><Input id="n-to" type="date" value={filters.to ?? ""} onChange={(e) => update({ to: e.target.value })} /></FormField>
      </form>
      {error && <ErrorState message={error} onRetry={load} />}
      {!data && !error && <LoadingState />}
      {data && (
        <section className={styles.card} aria-label="Notification list">
          {data.data.length === 0 ? <p className={styles.empty}>{filters.unread ? "You're all caught up." : "No notifications match."}</p> : (
            <ul className={styles.list}>
              {data.data.map((n) => (
                <li key={n.id} className={[styles.item, n.read ? "" : styles.unread].join(" ")}>
                  <div className={styles.itemBody}>
                    <p className={styles.itemTitle}>{n.title}{!n.read && <span className={styles.srOnly}> (unread)</span>}</p>
                    {n.summary && <p className={styles.meta}>{n.summary}</p>}
                    <p className={styles.meta}>{n.categoryLabel} · {formatDateTime(n.createdAt)}{n.priority === "HIGH" && <> · <span className={`${styles.badge} ${styles.high}`}>Important</span></>}</p>
                    {!n.available && <p className={styles.meta}>This module is currently unavailable.</p>}
                    {n.restricted && <p className={styles.meta}>Details hidden: you no longer have access to this record.</p>}
                  </div>
                  <div className={styles.actions}>
                    {n.link && <Button variant="secondary" onClick={() => open(n)}>Open</Button>}
                    {!n.read && <Button variant="ghost" onClick={() => markRead(n)}>Mark read</Button>}
                  </div>
                </li>
              ))}
            </ul>
          )}
          <Pagination page={filters.page} pageSize={PAGE_SIZE} total={data.meta.total} onPageChange={(p) => update({ page: p > 1 ? p : undefined })} />
        </section>
      )}
    </div>
  );
}
