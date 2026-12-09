import { useEffect, useState } from "react";
import { FormField, Input, Select } from "../../../shared/components/FormField.jsx";
import { insightsApi } from "../api.js";
import styles from "../Insights.module.css";

// Filters within the caller's scope (a site-limited user sees only their site).
export function InsightFilters({ value, onChange, fields = ["site", "department", "employmentType", "date", "period", "leaveType"] }) {
  const [opts, setOpts] = useState(null);
  useEffect(() => { insightsApi.filters().then((r) => setOpts(r.data)).catch(() => setOpts({ sites: [], departments: [], employmentTypes: [], leaveTypes: [] })); }, []);
  const set = (k) => (e) => onChange({ ...value, [k]: e.target.value || undefined, ...(k === "siteId" ? { departmentId: undefined } : {}) });
  if (!opts) return null;
  const site = opts.lockedSiteId ?? value.siteId;
  return (
    <div className={styles.filters}>
      {fields.includes("site") && !opts.lockedSiteId && (
        <FormField label="Site" htmlFor="f-site"><Select id="f-site" value={value.siteId ?? ""} onChange={set("siteId")}><option value="">All sites</option>{opts.sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select></FormField>
      )}
      {fields.includes("department") && (
        <FormField label="Department" htmlFor="f-dept"><Select id="f-dept" value={value.departmentId ?? ""} onChange={set("departmentId")}><option value="">All departments</option>
          {opts.departments.filter((d) => !site || d.site_id === site).map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</Select></FormField>
      )}
      {fields.includes("employmentType") && opts.employmentTypes.length > 0 && (
        <FormField label="Employment type" htmlFor="f-et"><Select id="f-et" value={value.employmentTypeId ?? ""} onChange={set("employmentTypeId")}><option value="">All</option>{opts.employmentTypes.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</Select></FormField>
      )}
      {fields.includes("date") && <FormField label="Date" htmlFor="f-date"><Input id="f-date" type="date" value={value.date ?? ""} onChange={set("date")} /></FormField>}
      {fields.includes("period") && (
        <FormField label="Trend period" htmlFor="f-period"><Select id="f-period" value={value.period ?? "30D"} onChange={set("period")}><option value="7D">Last 7 days</option><option value="30D">Last 30 days</option><option value="90D">Last 90 days</option></Select></FormField>
      )}
      {fields.includes("leaveType") && opts.leaveTypes.length > 0 && (
        <FormField label="Leave category" htmlFor="f-lt"><Select id="f-lt" value={value.leaveTypeId ?? ""} onChange={set("leaveTypeId")}><option value="">All</option>{opts.leaveTypes.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</Select></FormField>
      )}
    </div>
  );
}
