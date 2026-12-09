import { useCallback, useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { ErrorState, LoadingState } from "../../../shared/components/StatePanel.jsx";
import { formatDate } from "../../../shared/utilities/datetime.js";
import { insightsApi } from "../api.js";
import { InsightFilters } from "../components/InsightFilters.jsx";
import styles from "../Insights.module.css";

// HR setup and exceptions. Read-only: each issue links to the existing
// screen that resolves it; nothing is enrolled or assigned from here.
export function WorkforceSetupPage() {
  const [params, setParams] = useSearchParams();
  const filters = { siteId: params.get("siteId") ?? undefined, departmentId: params.get("departmentId") ?? undefined, issue: params.get("issue") ?? undefined };
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const key = params.toString();
  const load = useCallback(() => {
    setError(null);
    return insightsApi.setup(Object.fromEntries(new URLSearchParams(key))).then((r) => setData(r.data)).catch((e) => setError(e.message));
  }, [key]);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, [load]);
  const update = (patch) => { const next = new URLSearchParams(params); for (const [k, v] of Object.entries(patch)) (v ? next.set(k, v) : next.delete(k)); setParams(next, { replace: true }); };

  return (
    <div className={styles.page}>
      <div className={styles.header}>
        <div>
          <h1 className={styles.title}>Workforce setup</h1>
          {data && <p className={styles.subtitle}>{data.complete} of {data.total} employees fully set up · {formatDate(data.date)}</p>}
        </div>
      </div>
      <InsightFilters value={filters} onChange={(f) => update(f)} fields={["site", "department"]} />
      {error && <ErrorState message={error} onRetry={load} />}
      {!data && !error && <LoadingState />}
      {data && (
        <>
          {Object.entries(data.sources).filter(([, on]) => !on).map(([m]) => <p key={m} className={styles.notice}>{m[0].toUpperCase() + m.slice(1)} is unavailable, so its checks are skipped.</p>)}
          <div className={styles.kpis}>
            <button type="button" className={[styles.kpi, !filters.issue ? styles.tabActive : ""].join(" ")} onClick={() => update({ issue: undefined })}>
              <span className={styles.kpiValue}>{data.total - data.complete}</span><span className={styles.kpiLabel}>with anything missing</span></button>
            {Object.entries(data.issueTypes).map(([k, t]) => (
              <button key={k} type="button" className={[styles.kpi, filters.issue === k ? styles.tabActive : ""].join(" ")} onClick={() => update({ issue: k })} aria-pressed={filters.issue === k}>
                <span className={styles.kpiValue}>{data.counts[k]}</span><span className={styles.kpiLabel}>{t.label}</span></button>
            ))}
          </div>
          {data.missingSubmissions && data.missingSubmissions.length > 0 && (
            <p className={styles.warning}>Attendance not finalized on: {data.missingSubmissions.map((m) => formatDate(m.date)).join(", ")}. <Link to="/attendance">Open attendance</Link></p>
          )}
          <section className={styles.card}>
            <h2 className={styles.cardTitle}>{filters.issue ? data.issueTypes[filters.issue]?.label : "Employees with something to set up"}</h2>
            {data.employees.length === 0 ? <p className={styles.empty}>Everyone here is set up.</p> : (
              <ul className={styles.list}>
                {data.employees.map((e) => (
                  <li key={e.employeeId} className={styles.item}>
                    <span>{e.name} <span className={styles.meta}>{e.employeeCode}{e.department ? ` · ${e.department}` : ""}</span></span>
                    <span className={styles.actions}>{e.issues.map((i) => <Link key={i} to={data.issueTypes[i].fix}>{data.issueTypes[i].label}</Link>)}</span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}
    </div>
  );
}
