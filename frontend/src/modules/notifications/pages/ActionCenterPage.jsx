import { useCallback, useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { actionsApi } from "../../../core/api/notifications.js";
import { FormField, Input, Select } from "../../../shared/components/FormField.jsx";
import { Pagination } from "../../../shared/components/Pagination.jsx";
import { ErrorState, LoadingState } from "../../../shared/components/StatePanel.jsx";
import { formatDate, formatDateTime } from "../../../shared/utilities/datetime.js";
import styles from "../Notifications.module.css";

const PAGE_SIZE = 25;
const FILTERS = ["provider", "module", "category", "site", "department", "mine", "priority", "search", "sort", "page"];

// Action Center: the work waiting for you, listed by each module from its
// own rules. Opening an item takes you to that module; nothing is approved,
// completed or changed from this page.
export function ActionCenterPage() {
  const [params, setParams] = useSearchParams();
  const f = Object.fromEntries(FILTERS.map((k) => [k, params.get(k) ?? undefined]));
  const page = Number(f.page ?? 1);
  const [summary, setSummary] = useState(null);
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [search, setSearch] = useState(f.search ?? "");
  const key = params.toString();
  const load = useCallback(() => {
    setError(null);
    return Promise.all([actionsApi.summary(), actionsApi.list({ ...Object.fromEntries(new URLSearchParams(key)), pageSize: PAGE_SIZE })])
      .then(([s, l]) => { setSummary(s.data); setData(l.data); })
      .catch((e) => setError(e.message));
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

  return (
    <div className={styles.page}>
      <div className={styles.header}>
        <div>
          <h1 className={styles.title}>Action Center</h1>
          <p className={styles.subtitle}>Work waiting for you across D-SET. Items leave this list when the work is done in its module.</p>
        </div>
      </div>
      {summary && (
        <div className={styles.chips} role="group" aria-label="Kinds of work">
          <button type="button" className={[styles.chip, !f.provider ? styles.chipActive : ""].join(" ")} aria-pressed={!f.provider} onClick={() => update({ provider: undefined })}>
            All <span className={styles.count}>{summary.total}</span></button>
          {summary.providers.filter((p) => p.error || p.count > 0).map((p) => (
            <button key={p.id} type="button" className={[styles.chip, f.provider === p.id ? styles.chipActive : ""].join(" ")} aria-pressed={f.provider === p.id} onClick={() => update({ provider: p.id })}>
              {p.label} <span className={styles.count}>{p.error ? "?" : p.count}</span></button>
          ))}
        </div>
      )}
      <form className={styles.filters} onSubmit={(e) => { e.preventDefault(); update({ search: search.trim() }); }}>
        <FormField label="Search" htmlFor="a-search"><Input id="a-search" type="search" value={search} onChange={(e) => setSearch(e.target.value)} maxLength={80} /></FormField>
        {data?.facets.categories.length > 1 && (
          <FormField label="Type" htmlFor="a-category">
            <Select id="a-category" value={f.category ?? ""} onChange={(e) => update({ category: e.target.value })}>
              <option value="">All types</option>{data.facets.categories.map((c) => <option key={c}>{c}</option>)}
            </Select>
          </FormField>
        )}
        {data?.facets.sites.length > 1 && (
          <FormField label="Site" htmlFor="a-site">
            <Select id="a-site" value={f.site ?? ""} onChange={(e) => update({ site: e.target.value })}>
              <option value="">All sites</option>{data.facets.sites.map((c) => <option key={c}>{c}</option>)}
            </Select>
          </FormField>
        )}
        {data?.facets.departments.length > 1 && (
          <FormField label="Department" htmlFor="a-dept">
            <Select id="a-dept" value={f.department ?? ""} onChange={(e) => update({ department: e.target.value })}>
              <option value="">All departments</option>{data.facets.departments.map((c) => <option key={c}>{c}</option>)}
            </Select>
          </FormField>
        )}
        <FormField label="Show" htmlFor="a-mine">
          <Select id="a-mine" value={f.mine === "true" ? "mine" : f.priority === "HIGH" ? "high" : ""} onChange={(e) => update({ mine: e.target.value === "mine" ? "true" : undefined, priority: e.target.value === "high" ? "HIGH" : undefined })}>
            <option value="">Everything I can act on</option><option value="mine">Assigned to me</option><option value="high">Urgent</option>
          </Select>
        </FormField>
        <FormField label="Sort" htmlFor="a-sort">
          <Select id="a-sort" value={f.sort ?? "oldest"} onChange={(e) => update({ sort: e.target.value === "oldest" ? undefined : e.target.value })}>
            <option value="oldest">Oldest first</option><option value="newest">Newest first</option><option value="due">Due date</option>
          </Select>
        </FormField>
      </form>
      {error && <ErrorState message={error} onRetry={load} />}
      {!data && !error && <LoadingState />}
      {data && (
        <>
          {data.providerErrors.length > 0 && <p className={styles.warning} role="status">Couldn&apos;t check: {data.providerErrors.map((e) => e.label).join(", ")}. These may have items that aren&apos;t shown.</p>}
          {data.unavailable.length > 0 && <p className={styles.notice}>Unavailable right now: {[...new Set(data.unavailable.map((u) => u.label))].join(", ")}.</p>}
          <section className={styles.card} aria-label="Actions">
            {data.items.length === 0 ? <p className={styles.empty}>Nothing waiting for you here.</p> : (
              <ul className={styles.list}>
                {data.items.map((x) => (
                  <li key={`${x.provider}:${x.id}`} className={styles.item}>
                    <div className={styles.itemBody}>
                      <p className={styles.itemTitle}><Link to={x.to}>{x.title}</Link></p>
                      {x.summary && <p className={styles.meta}>{x.summary}</p>}
                      <p className={styles.meta}>
                        <span className={[styles.badge, x.priority === "HIGH" ? styles.high : ""].join(" ")}>{x.status}</span>
                        {" "}{x.category}{x.site ? ` · ${x.site}` : ""}{x.department ? ` · ${x.department}` : ""}
                        {x.dueDate ? ` · due ${formatDate(x.dueDate)}` : x.createdAt ? ` · since ${formatDateTime(x.createdAt)}` : ""}
                      </p>
                    </div>
                  </li>
                ))}
              </ul>
            )}
            <Pagination page={page} pageSize={PAGE_SIZE} total={data.total} onPageChange={(p) => update({ page: p > 1 ? p : undefined })} />
          </section>
        </>
      )}
    </div>
  );
}
