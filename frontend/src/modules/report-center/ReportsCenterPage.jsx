import { useCallback, useEffect, useMemo, useState } from "react";
import { useAuth } from "../../core/auth/AuthContext.jsx";
import { Button } from "../../shared/components/Button.jsx";
import { FormField, Input } from "../../shared/components/FormField.jsx";
import { ErrorState, LoadingState } from "../../shared/components/StatePanel.jsx";
import { formatDateTime } from "../../shared/utilities/datetime.js";
import { downloadBlob } from "../../shared/utilities/download.js";
import { reportCenterApi } from "./api.js";
import { ReportFilters } from "./ReportFilters.jsx";
import styles from "./ReportsCenter.module.css";

const CONFIDENTIALITY = { CONFIDENTIAL: "Confidential", RESTRICTED: "Restricted" };
const FORMAT = { XLSX: "Excel workbook", COMBINED: "Combined workbook", ZIP: "ZIP of workbooks" };
const today = () => new Date().toISOString().slice(0, 10);
const fileName = (format, id) => (format === "ZIP" ? `reports_${today()}.zip` : format === "COMBINED" ? `combined_reports_${today()}.xlsx` : `${(id ?? "report").replace(/[^a-z0-9]+/gi, "_")}_${today()}.xlsx`);

// Reports & Exports Center: find a report, set its filters, download it, or
// combine several. Contextual export buttons in each module stay as they are.
export function ReportsCenterPage() {
  const { hasPermission } = useAuth();
  const [tab, setTab] = useState("reports");
  const [catalog, setCatalog] = useState(null);
  const [options, setOptions] = useState(null);
  const [error, setError] = useState(null);
  const load = useCallback(() => {
    setError(null);
    return Promise.all([reportCenterApi.catalog(), reportCenterApi.options()])
      .then(([c, o]) => { setCatalog(c.data); setOptions(o.data); })
      .catch((e) => setError(e.message));
  }, []);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, [load]);

  if (error) return <ErrorState message={error} onRetry={load} />;
  if (!catalog || !options) return <LoadingState />;
  return (
    <div className={styles.page}>
      <div className={styles.header}>
        <div>
          <h1 className={styles.title}>Reports &amp; Exports</h1>
          <p className={styles.subtitle}>Excel reports from every module you work with. Files are made when you ask and aren&apos;t kept.</p>
        </div>
      </div>
      <div className={styles.chips} role="tablist" aria-label="Reports and exports">
        {[["reports", "Reports"], ["history", "My exports"], ["saved", "Saved selections"]].map(([k, l]) => (
          <button key={k} type="button" role="tab" aria-selected={tab === k} className={[styles.chip, tab === k ? styles.chipActive : ""].join(" ")} onClick={() => setTab(k)}>{l}</button>
        ))}
      </div>
      {tab === "reports" && <Catalog catalog={catalog} options={options} canPickEmployees={hasPermission("employees.view")} />}
      {tab === "history" && <History canAudit={hasPermission("report_center.audit")} />}
      {tab === "saved" && <Saved />}
    </div>
  );
}

function Catalog({ catalog, options, canPickEmployees }) {
  const onlyMine = catalog.reports.length > 0 && catalog.reports.every((r) => r.self);
  const [category, setCategory] = useState(onlyMine ? "MY" : "");
  const [search, setSearch] = useState("");
  const [active, setActive] = useState(null);
  const [filters, setFilters] = useState({});
  const [selection, setSelection] = useState([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(null);
  const [saveName, setSaveName] = useState("");

  const present = useMemo(() => Object.keys(catalog.categories).filter((c) => catalog.reports.some((r) => r.category === c)), [catalog]);
  const term = search.trim().toLowerCase();
  const shown = catalog.reports.filter((r) => (!category || r.category === category) && (!term || `${r.title} ${r.description}`.toLowerCase().includes(term)));
  const report = catalog.reports.find((r) => r.id === active);
  const filtersFor = (id) => filters[id] ?? {};
  const choose = (id) => { setActive(id); setMessage(null); };
  const toggle = (id) => setSelection((s) => (s.includes(id) ? s.filter((x) => x !== id) : s.length >= catalog.limits.reportsPerExport ? s : [...s, id]));

  const download = async (format, ids) => {
    setBusy(true); setMessage(null);
    try {
      const blob = await reportCenterApi.export({ format, reports: ids.map((id) => ({ id, filters: filtersFor(id) })) });
      await downloadBlob(blob, fileName(format, ids[0]));
      setMessage({ kind: "notice", text: `${FORMAT[format]} downloaded.` });
    } catch (e) {
      setMessage({ kind: "warning", text: e.message });
    } finally { setBusy(false); }
  };
  const saveSelection = async () => {
    setBusy(true);
    try {
      await reportCenterApi.save({ name: saveName.trim(), format: selection.length > 1 ? "COMBINED" : "XLSX", reports: selection.map((id) => ({ id, filters: filtersFor(id) })) });
      setSaveName(""); setMessage({ kind: "notice", text: "Selection saved. Find it under Saved selections." });
    } catch (e) { setMessage({ kind: "warning", text: e.message }); } finally { setBusy(false); }
  };
  const summary = (r) => {
    const f = filtersFor(r.id);
    const parts = r.filters.map((d) => {
      if (d.key === "period") return `${options.presets[f.period ?? d.default ?? "CURRENT_MONTH"]}${f.period === "CUSTOM" && f.from && f.to ? ` (${f.from} to ${f.to})` : ""}`;
      const v = f[d.key];
      if (!v) return d.required ? `${d.key === "siteId" ? "site" : d.key === "employeeId" ? "employee" : d.key} needed` : null;
      const list = { siteId: options.sites, departmentId: options.departments, leaveTypeId: options.leaveTypes, employmentTypeId: options.employmentTypes, rotationPolicyId: options.rotationPolicies }[d.key];
      return list?.find((o) => o.id === v)?.name ?? d.labels?.[v] ?? v;
    }).filter(Boolean);
    return parts.length ? parts.join(" · ") : "No filters";
  };

  if (!catalog.reports.length) return <p className={styles.empty}>There are no reports for your account yet.</p>;
  return (
    <>
      {catalog.unavailable.length > 0 && <p className={styles.notice}>Some reports are hidden while these modules are unavailable: {catalog.unavailable.join(", ")}.</p>}
      <div className={styles.chips} aria-label="Categories">
        {!onlyMine && <button type="button" className={[styles.chip, !category ? styles.chipActive : ""].join(" ")} aria-pressed={!category} onClick={() => setCategory("")}>All</button>}
        {present.map((c) => <button key={c} type="button" className={[styles.chip, category === c ? styles.chipActive : ""].join(" ")} aria-pressed={category === c} onClick={() => setCategory(c)}>{catalog.categories[c]}</button>)}
      </div>
      <div className={styles.layout}>
        <section className={styles.card} aria-label="Report list">
          <FormField label="Find a report" htmlFor="rc-search"><Input id="rc-search" type="search" value={search} onChange={(e) => setSearch(e.target.value)} maxLength={80} /></FormField>
          {shown.length === 0 ? <p className={styles.empty}>No reports match.</p> : (
            <ul className={styles.list}>
              {shown.map((r) => (
                <li key={r.id} className={[styles.item, active === r.id ? styles.itemSelected : ""].join(" ")}>
                  <input type="checkbox" className={styles.check} aria-label={`Add ${r.title} to a combined export`} checked={selection.includes(r.id)} onChange={() => toggle(r.id)} />
                  <button type="button" className={styles.pick} onClick={() => choose(r.id)} aria-current={active === r.id}>
                    <span className={styles.pickTitle}>{r.title}{CONFIDENTIALITY[r.confidentiality] && <span className={[styles.badge, r.confidentiality === "RESTRICTED" ? styles.restricted : ""].join(" ")}>{CONFIDENTIALITY[r.confidentiality]}</span>}</span>
                    <span className={styles.meta}>{r.description}</span>
                    {r.readOnly && <span className={styles.meta}>{r.moduleName} is read-only: historical data only.</span>}
                  </button>
                </li>
              ))}
            </ul>
          )}
          {catalog.planned.BACKUP && <p className={styles.meta}>{catalog.planned.BACKUP}: not available yet.</p>}
        </section>
        <section className={styles.card} aria-label="Report settings">
          {!report ? <p className={styles.empty}>Choose a report to set its filters and download it.</p> : (
            <>
              <h2 className={styles.cardTitle}>{report.title}</h2>
              <p className={styles.meta}>{report.description}</p>
              {report.filters.length > 0 && <ReportFilters report={report} value={filtersFor(report.id)} onChange={(v) => setFilters({ ...filters, [report.id]: v })} options={options} canPickEmployees={canPickEmployees} />}
              <p className={styles.preview} aria-live="polite">{summary(report)}</p>
              <div className={styles.actions}>
                <Button onClick={() => download("XLSX", [report.id])} loading={busy}>Download Excel</Button>
                <Button variant="secondary" onClick={() => toggle(report.id)}>{selection.includes(report.id) ? "Remove from selection" : "Add to selection"}</Button>
              </div>
            </>
          )}
          {message && <p role="status" className={styles[message.kind]}>{message.text}</p>}
        </section>
      </div>
      {selection.length > 0 && (
        <section className={[styles.card, styles.selection].join(" ")} aria-label="Selected reports">
          <h2 className={styles.cardTitle}>{selection.length} report{selection.length === 1 ? "" : "s"} selected</h2>
          <ul className={styles.list}>
            {selection.map((id) => {
              const r = catalog.reports.find((x) => x.id === id);
              return <li key={id} className={styles.item}><span className={styles.pick}><span className={styles.pickTitle}>{r?.title ?? id}</span><span className={styles.meta}>{r ? summary(r) : ""}</span></span>
                <Button variant="ghost" onClick={() => toggle(id)}>Remove</Button></li>;
            })}
          </ul>
          <p className={styles.meta}>Every report is checked before anything is made. If one can&apos;t be produced, nothing is downloaded and you&apos;ll see why.</p>
          <div className={styles.actions}>
            <Button onClick={() => download("COMBINED", selection)} loading={busy} disabled={selection.length < 2}>Download combined workbook</Button>
            <Button variant="secondary" onClick={() => download("ZIP", selection)} disabled={busy}>Download ZIP</Button>
          </div>
          <div className={styles.actions}>
            <FormField label="Save this selection as" htmlFor="rc-save"><Input id="rc-save" value={saveName} maxLength={100} onChange={(e) => setSaveName(e.target.value)} /></FormField>
            <Button variant="secondary" onClick={saveSelection} disabled={busy || !saveName.trim()}>Save</Button>
          </div>
        </section>
      )}
    </>
  );
}

function History({ canAudit }) {
  const [all, setAll] = useState(false);
  const [rows, setRows] = useState(null);
  const [error, setError] = useState(null);
  const [message, setMessage] = useState("");
  const load = useCallback(() => reportCenterApi.history(all).then((r) => setRows(r.data)).catch((e) => setError(e.message)), [all]);
  useEffect(() => {
     
    load();
  }, [load]);
  const again = async (x) => {
    setMessage("");
    try { await downloadBlob(await reportCenterApi.rerun(x.id), fileName(x.format, x.reports[0]?.id)); await load(); } catch (e) { setMessage(e.message); }
  };
  if (error) return <ErrorState message={error} onRetry={load} />;
  if (!rows) return <LoadingState />;
  return (
    <section className={styles.card} aria-label="Export history">
      <p className={styles.meta}>Only what was asked for is kept (reports, filters, counts), never the files. Downloading again makes a fresh file with today&apos;s data and your current access.</p>
      {canAudit && <label className={styles.actions}><input type="checkbox" className={styles.check} checked={all} onChange={(e) => setAll(e.target.checked)} /> Show everyone&apos;s exports</label>}
      {message && <p role="status" className={styles.warning}>{message}</p>}
      {rows.length === 0 ? <p className={styles.empty}>No exports yet.</p> : (
        <div className={styles.tableWrap}>
          <table className={styles.table}>
            <thead><tr><th scope="col">When</th>{all && <th scope="col">By</th>}<th scope="col">Reports</th><th scope="col">Format</th><th scope="col">Result</th><th scope="col"><span className={styles.meta}>Action</span></th></tr></thead>
            <tbody>
              {rows.map((x) => (
                <tr key={x.id}>
                  <td>{formatDateTime(x.createdAt)}</td>
                  {all && <td>{x.user}</td>}
                  <td>{x.reports.map((r) => <div key={r.id}><strong>{r.title}</strong>{r.filters && <div className={styles.meta}>{r.filters}</div>}{r.rows !== null && <div className={styles.meta}>{r.rows} rows</div>}</div>)}</td>
                  <td>{FORMAT[x.format]}</td>
                  <td>{x.status === "SUCCEEDED" ? `Done${x.sizeBytes ? ` · ${Math.max(1, Math.round(x.sizeBytes / 1024))} KB` : ""}` : x.status === "REJECTED" ? `Refused: ${x.error ?? ""}` : x.status === "FAILED" ? `Failed: ${x.error ?? ""}` : "In progress"}</td>
                  <td>{x.own && x.status === "SUCCEEDED" && <Button variant="secondary" onClick={() => again(x)}>Download again</Button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function Saved() {
  const [rows, setRows] = useState(null);
  const [error, setError] = useState(null);
  const [message, setMessage] = useState("");
  const load = useCallback(() => reportCenterApi.saved().then((r) => setRows(r.data)).catch((e) => setError(e.message)), []);
  useEffect(() => {
     
    load();
  }, [load]);
  const runIt = async (s) => {
    setMessage("");
    try { await downloadBlob(await reportCenterApi.runSaved(s.id), fileName(s.format, s.reports[0]?.id)); } catch (e) { setMessage(e.message); }
  };
  if (error) return <ErrorState message={error} onRetry={load} />;
  if (!rows) return <LoadingState />;
  return (
    <section className={styles.card} aria-label="Saved selections">
      <p className={styles.meta}>A saved selection keeps report choices and filters only. It&apos;s checked against your current access every time you use it.</p>
      {message && <p role="status" className={styles.warning}>{message}</p>}
      {rows.length === 0 ? <p className={styles.empty}>Nothing saved yet. Select reports and save them from the Reports tab.</p> : (
        <ul className={styles.list}>
          {rows.map((s) => (
            <li key={s.id} className={styles.item}>
              <span className={styles.pick}><span className={styles.pickTitle}>{s.name}</span>
                <span className={styles.meta}>{s.reports.length} report{s.reports.length === 1 ? "" : "s"} · {FORMAT[s.format]}{s.usable ? "" : " · some of these reports aren't available to you now"}</span></span>
              <Button onClick={() => runIt(s)} disabled={!s.usable}>Download</Button>
              <Button variant="ghost" onClick={() => reportCenterApi.archiveSaved(s.id).then(load).catch((e) => setMessage(e.message))}>Remove</Button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
