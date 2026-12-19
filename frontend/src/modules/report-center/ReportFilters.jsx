import { useEffect, useState } from "react";
import { FormField, Input, Select } from "../../shared/components/FormField.jsx";
import { reportCenterApi } from "./api.js";
import styles from "./ReportsCenter.module.css";

const OPTION_LISTS = { siteId: ["sites", "Site"], departmentId: ["departments", "Department"], leaveTypeId: ["leaveTypes", "Leave category"],
  employmentTypeId: ["employmentTypes", "Employment type"], rotationPolicyId: ["rotationPolicies", "Rotation policy"] };

// Controls for exactly the filters a report declares. Values are sent as
// chosen; the server validates them and enforces scope.
export function ReportFilters({ report, value, onChange, options, canPickEmployees }) {
  const set = (k, v) => onChange({ ...value, [k]: v || undefined });
  const id = (k) => `rf-${report.id}-${k}`;
  return (
    <div className={styles.filters}>
      {report.filters.map((f) => {
        if (f.key === "period") {
          const preset = value.period ?? f.default ?? "CURRENT_MONTH";
          return (
            <div key="period" className={styles.period}>
              <FormField label="Period" htmlFor={id("period")}>
                <Select id={id("period")} value={preset} onChange={(e) => onChange({ ...value, period: e.target.value, from: undefined, to: undefined })}>
                  {f.presets.map((p) => <option key={p} value={p}>{options?.presets?.[p] ?? p}</option>)}
                </Select>
              </FormField>
              {preset === "CUSTOM" && (
                <>
                  <FormField label="From" htmlFor={id("from")} required><Input id={id("from")} type="date" value={value.from ?? ""} onChange={(e) => set("from", e.target.value)} /></FormField>
                  <FormField label="Until" htmlFor={id("to")} required><Input id={id("to")} type="date" value={value.to ?? ""} onChange={(e) => set("to", e.target.value)} /></FormField>
                </>
              )}
              {f.maxDays && f.maxDays <= 731 && <p className={styles.hint}>Up to {f.maxDays} days.</p>}
            </div>
          );
        }
        if (OPTION_LISTS[f.key]) {
          const [list, label] = OPTION_LISTS[f.key];
          let items = options?.[list] ?? [];
          if (f.key === "departmentId" && value.siteId) items = items.filter((d) => d.site_id === value.siteId);
          return (
            <FormField key={f.key} label={label} htmlFor={id(f.key)} required={f.required}>
              <Select id={id(f.key)} value={value[f.key] ?? ""} onChange={(e) => set(f.key, e.target.value)}>
                <option value="">{f.required ? `Choose a ${label.toLowerCase()}` : `All in your scope`}</option>
                {items.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
              </Select>
            </FormField>
          );
        }
        if (f.key === "status" || f.key === "kind") {
          return (
            <FormField key={f.key} label={f.key === "kind" ? "Type" : "Status"} htmlFor={id(f.key)}>
              <Select id={id(f.key)} value={value[f.key] ?? ""} onChange={(e) => set(f.key, e.target.value)}>
                <option value="">All</option>
                {f.values.map((v) => <option key={v} value={v}>{f.labels?.[v] ?? v}</option>)}
              </Select>
            </FormField>
          );
        }
        if (f.key === "employeeId") return <EmployeePicker key="employeeId" id={id("employeeId")} required={f.required} value={value.employeeId} onChange={(v) => set("employeeId", v)} enabled={canPickEmployees} />;
        if (f.key === "date") return <FormField key="date" label="Date" htmlFor={id("date")}><Input id={id("date")} type="date" value={value.date ?? ""} onChange={(e) => set("date", e.target.value)} /></FormField>;
        if (f.key === "search") return <FormField key="search" label="Reference contains" htmlFor={id("search")}><Input id={id("search")} value={value.search ?? ""} maxLength={80} onChange={(e) => set("search", e.target.value)} /></FormField>;
        return null;
      })}
    </div>
  );
}

function EmployeePicker({ id, value, onChange, required, enabled }) {
  const [search, setSearch] = useState("");
  const [results, setResults] = useState([]);
  useEffect(() => {
    if (!enabled || search.trim().length < 2) return undefined;
    const t = setTimeout(() => reportCenterApi.employees(search.trim()).then((r) => setResults(r.data)).catch(() => setResults([])), 250);
    return () => clearTimeout(t);
  }, [search, enabled]);
  if (!enabled) return <p className={styles.hint}>{required ? "This report needs an employee, which you can't choose here." : ""}</p>;
  return (
    <FormField label="Employee" htmlFor={id} required={required} hint="Type at least two letters of a name or employee ID.">
      <Input id={id} type="search" value={search} onChange={(e) => setSearch(e.target.value)} />
      {results.length > 0 && (
        <Select aria-label="Matching employees" value={value ?? ""} onChange={(e) => onChange(e.target.value)}>
          <option value="">{required ? "Choose an employee" : "Everyone in scope"}</option>
          {results.map((r) => <option key={r.id} value={r.id}>{r.label}</option>)}
        </Select>
      )}
    </FormField>
  );
}
