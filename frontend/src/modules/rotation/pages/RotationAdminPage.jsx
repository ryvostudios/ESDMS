import { useCallback, useEffect, useState } from "react";
import { useAuth } from "../../../core/auth/AuthContext.jsx";
import { Button } from "../../../shared/components/Button.jsx";
import { Dialog } from "../../../shared/components/Dialog.jsx";
import { FormField, Input, Select, Textarea } from "../../../shared/components/FormField.jsx";
import { ErrorState, LoadingState } from "../../../shared/components/StatePanel.jsx";
import { StatusBadge } from "../../../shared/components/StatusBadge.jsx";
import { ImportPanel, ReportList } from "../../../shared/components/WorkbookPanels.jsx";
import { formatDate, formatDateTime } from "../../../shared/utilities/datetime.js";
import { downloadBlob } from "../../../shared/utilities/download.js";
import { CATEGORY_LABEL, days, explain, rotationApi } from "../api.js";
import styles from "../Rotation.module.css";
import { BulkAdjustDialog } from "../../../shared/components/BulkAdjustDialog.jsx";

const TABS = [
  ["employees", "Employees", ["rotation.view", "rotation.assign", "rotation.adjust"]],
  ["policies", "Policies", ["rotation.manage", "rotation.assign"]],
  ["import", "Opening balances", ["rotation.opening_balance.manage"]],
  ["reports", "Reports", ["rotation.export"]],
];
const today = () => new Date().toISOString().slice(0, 10);
const SETUP = { NOT_ENROLLED: ["No policy", "neutral"], OPENING_PENDING: ["Opening balance pending", "warning"], ACTIVE: ["Active", "success"] };

export function RotationAdminPage() {
  const { hasPermission } = useAuth();
  const tabs = TABS.filter(([, , p]) => hasPermission(...p));
  const [tab, setTab] = useState(tabs[0]?.[0]);
  const [policies, setPolicies] = useState(null);
  const [error, setError] = useState(null);
  const loadPolicies = useCallback(() => (hasPermission("rotation.manage", "rotation.view", "rotation.assign")
    ? rotationApi.policies().then((r) => setPolicies(r.data)).catch((e) => setError(e.message)) : Promise.resolve(setPolicies([]))), [hasPermission]);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    loadPolicies();
  }, [loadPolicies]);
  const reports = useCallback(() => rotationApi.reports(), []);

  return (
    <div className={styles.page}>
      <div className={styles.header}>
        <h1 className={styles.title}>Rotation</h1>
        <nav className={styles.tabs} aria-label="Rotation sections">
          {tabs.map(([key, label]) => (
            <button key={key} type="button" className={[styles.tab, tab === key ? styles.tabActive : ""].join(" ")} aria-current={tab === key} onClick={() => setTab(key)}>{label}</button>
          ))}
        </nav>
      </div>
      {error && <ErrorState message={error} onRetry={loadPolicies} />}
      {!policies && !error && <LoadingState />}
      {policies && tab === "policies" && <Policies policies={policies} onChanged={loadPolicies} />}
      {policies && tab === "employees" && <Employees policies={policies} />}
      {tab === "import" && <ImportPanel api={rotationApi} label="Import opening rotation balances" />}
      {tab === "reports" && <ReportList load={reports} download={async (key, params) => downloadBlob(await rotationApi.report(key, params), `rotation_${key}.xlsx`)} />}
    </div>
  );
}

const EMPTY_VERSION = { effectiveFrom: today(), requiredDays: "", earnedDays: "", expiryMonths: "12", maxBalanceDays: "",
  categoryCredits: { PRESENT: 1, HALF_DAY: 0.5, PUBLIC_HOLIDAY: 0, LEAVE: 0, OFF_DUTY: 0, ROTATION: 0, ABSENT: 0, OTHER: 0 } };
const versionBody = (v) => ({ effectiveFrom: v.effectiveFrom, requiredDays: Number(v.requiredDays), earnedDays: Number(v.earnedDays),
  categoryCredits: Object.fromEntries(Object.entries(v.categoryCredits).map(([k, n]) => [k, Number(n)])),
  expiryMonths: v.expiryMonths === "" ? null : Number(v.expiryMonths), maxBalanceDays: v.maxBalanceDays === "" ? null : Number(v.maxBalanceDays) });

function Policies({ policies, onChanged }) {
  const { hasPermission } = useAuth();
  const [editing, setEditing] = useState(null);
  const close = useCallback(() => setEditing(null), []);
  const [error, setError] = useState(null);
  return (
    <section className={styles.section}>
      <p className={styles.notice}>No rotation policy is official until HR creates it here. Example figures (such as 26 working days earning 4 rotation days) are only examples.</p>
      {hasPermission("rotation.manage") && <div className={styles.formActions}><Button onClick={() => setEditing({})}>New policy</Button></div>}
      {error && <p className={styles.error} role="alert">{error}</p>}
      {!policies.length && <p className={styles.empty}>No rotation policies yet.</p>}
      <ul className={styles.list}>
        {policies.map((p) => (
          <li key={p.id} className={styles.row}>
            <span className={styles.rowMain}>
              <span className={styles.rowTitle}>{p.name} <span className={styles.meta}>({p.work_days} on / {p.off_days} off · {p.enrolled} employee(s))</span></span>
              <span className={styles.meta}>{p.currentVersion ? explain(p.currentVersion) : "No entitlement rules yet — add a version before assigning it."}</span>
              {p.versions.length > 1 && <span className={styles.meta}>{p.versions.length} versions; earned entitlement keeps the version it was earned under.</span>}
            </span>
            <StatusBadge tone={p.is_active ? "success" : "neutral"} label={p.is_active ? "Active" : "Archived"} />
            {hasPermission("rotation.manage") && (
              <span className={styles.rowActions}>
                {p.is_active && <Button variant="secondary" onClick={() => setEditing({ policy: p })}>New version</Button>}
                <Button variant="secondary" onClick={async () => { try { await rotationApi.updatePolicy(p.id, { isActive: !p.is_active }); await onChanged(); } catch (e) { setError(e.message); } }}>{p.is_active ? "Archive" : "Restore"}</Button>
              </span>
            )}
          </li>
        ))}
      </ul>
      {hasPermission("rotation.manage") && policies.map(p => <ApproachingSetting key={`${p.id}-${p.settings_revision}`} policy={p} onChanged={onChanged} />)}
      <Simulator />
      {editing && <PolicyDialog policy={editing.policy} onClose={close} onSaved={onChanged} />}
    </section>
  );
}

export function ApproachingSetting({ policy, onChanged }) {
  const [percent, setPercent] = useState(String(policy.approaching_percent));
  const [history, setHistory] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  async function save(event) {
    event.preventDefault(); setBusy(true); setError(null);
    try {
      await rotationApi.updatePolicy(policy.id, { approachingPercent: Number(percent), settingsRevision: policy.settings_revision });
      await onChanged();
    } catch (e) { setError(e.message); } finally { setBusy(false); }
  }
  return <section className={styles.section}>
    <h3>{policy.name} — approaching eligibility</h3>
    <form onSubmit={save}>
      <FormField label="Eligible cycle remaining (%)" htmlFor={`approaching-${policy.id}`}
        hint="1–100%. An employee is close when eligible days remaining are at most this percentage of the required cycle. Default 25%. Uses the last accrual snapshot; earned days are unchanged. Applies wherever this policy is assigned.">
        <Input id={`approaching-${policy.id}`} type="number" min="1" max="100" step="1" required value={percent} onChange={e => setPercent(e.target.value)} />
      </FormField>
      <Button type="submit" loading={busy} disabled={Number(percent) === policy.approaching_percent}>Save threshold</Button>
      <Button variant="secondary" onClick={() => setPercent("25")}>Use default 25%</Button>
    </form>
    <Button variant="secondary" onClick={async () => { try { setHistory((await rotationApi.thresholdHistory(policy.id)).data); } catch (e) { setError(e.message); } }}>View threshold history</Button>
    {error && <p role="alert">{error}</p>}
    {history && <ul>{history.length ? history.map((h, i) => <li key={i}>{formatDateTime(h.created_at)} · {h.actor} · {h.before}% → {h.after}%</li>) : <li>No threshold changes recorded.</li>}</ul>}
  </section>;
}

function VersionFields({ v, set }) {
  return (
    <>
      <FormField label="Takes effect on" htmlFor="v-from" hint="Today or later. Past entitlement is never reinterpreted."><Input id="v-from" type="date" min={today()} value={v.effectiveFrom} onChange={(e) => set({ effectiveFrom: e.target.value })} /></FormField>
      <FormField label="Eligible days per cycle" htmlFor="v-req"><Input id="v-req" type="number" min="1" step="0.5" value={v.requiredDays} onChange={(e) => set({ requiredDays: e.target.value })} /></FormField>
      <FormField label="Rotation days earned per cycle" htmlFor="v-earn"><Input id="v-earn" type="number" min="0.5" step="0.5" value={v.earnedDays} onChange={(e) => set({ earnedDays: e.target.value })} /></FormField>
      <FormField label="Expires after (months)" htmlFor="v-exp" hint="Blank = never. Requested default: 12."><Input id="v-exp" type="number" min="1" max="120" value={v.expiryMonths} onChange={(e) => set({ expiryMonths: e.target.value })} /></FormField>
      <FormField label="Maximum balance (days)" htmlFor="v-max" hint="Blank = no limit."><Input id="v-max" type="number" min="0.5" step="0.5" value={v.maxBalanceDays} onChange={(e) => set({ maxBalanceDays: e.target.value })} /></FormField>
      <fieldset className={styles.wide}>
        <legend className={styles.meta}>How much each finalized day counts (0 = not counted, 1 = full day)</legend>
        <div className={styles.form}>
          {Object.entries(CATEGORY_LABEL).map(([k, label]) => (
            <FormField key={k} label={label} htmlFor={`cc-${k}`}>
              <Select id={`cc-${k}`} value={String(v.categoryCredits[k])} onChange={(e) => set({ categoryCredits: { ...v.categoryCredits, [k]: Number(e.target.value) } })}>
                <option value="0">Not counted</option><option value="0.5">Half day</option><option value="1">Full day</option>
              </Select>
            </FormField>
          ))}
        </div>
      </fieldset>
      <p className={styles.meta}>Accrual counts completed cycles only. Proportional accrual needs a confirmed rounding rule and isn't available yet.</p>
    </>
  );
}

function PolicyDialog({ policy, onClose, onSaved }) {
  const current = policy?.currentVersion;
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [workDays, setWorkDays] = useState("");
  const [offDays, setOffDays] = useState("");
  const [v, setV] = useState(current ? { ...EMPTY_VERSION, requiredDays: current.requiredDays, earnedDays: current.earnedDays, expiryMonths: current.expiryMonths ?? "",
    maxBalanceDays: current.maxBalanceDays ?? "", categoryCredits: { ...EMPTY_VERSION.categoryCredits, ...current.categoryCredits } } : EMPTY_VERSION);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const valid = Number(v.requiredDays) > 0 && Number(v.earnedDays) > 0 && (policy || (name.trim() && Number(workDays) > 0 && offDays !== ""));
  const preview = valid ? explain({ ...versionBody(v), categoryCredits: versionBody(v).categoryCredits }) : null;
  async function save(e) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (policy) await rotationApi.addVersion(policy.id, versionBody(v));
      else await rotationApi.createPolicy({ name: name.trim(), ...(description.trim() ? { description: description.trim() } : {}), workDays: Number(workDays), offDays: Number(offDays), version: versionBody(v) });
      await onSaved();
      onClose();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog open onClose={onClose} title={policy ? `New version of ${policy.name}` : "New rotation policy"} labelledBy="rot-policy-title">
      <form className={styles.dialogBody} onSubmit={save}>
        <div className={styles.form}>
          {!policy && <FormField label="Name" htmlFor="p-name"><Input id="p-name" maxLength={100} value={name} onChange={(e) => setName(e.target.value)} /></FormField>}
          {!policy && <FormField label="Work days in pattern" htmlFor="p-work"><Input id="p-work" type="number" min="1" value={workDays} onChange={(e) => setWorkDays(e.target.value)} /></FormField>}
          {!policy && <FormField label="Off days in pattern" htmlFor="p-off"><Input id="p-off" type="number" min="0" value={offDays} onChange={(e) => setOffDays(e.target.value)} /></FormField>}
          {!policy && <FormField label="Description" htmlFor="p-desc"><Textarea id="p-desc" maxLength={1000} value={description} onChange={(e) => setDescription(e.target.value)} /></FormField>}
          <VersionFields v={v} set={(patch) => setV((x) => ({ ...x, ...patch }))} />
        </div>
        {preview && <p className={styles.notice} aria-live="polite"><strong>Preview:</strong> {preview}</p>}
        {error && <p className={styles.error} role="alert">{error}</p>}
        <div className={styles.dialogActions}>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" loading={busy} disabled={!valid}>{policy ? "Save version" : "Create policy"}</Button>
        </div>
      </form>
    </Dialog>
  );
}

function Simulator() {
  const [v, setV] = useState({ requiredDays: 26, earnedDays: 4, expiryMonths: 12, maxBalanceDays: "", categoryCredits: EMPTY_VERSION.categoryCredits });
  const [counts, setCounts] = useState({ PRESENT: 26, HALF_DAY: 0, PUBLIC_HOLIDAY: 0 });
  const [result, setResult] = useState(null);
  const [error, setError] = useState(null);
  useEffect(() => {
    const t = setTimeout(() => {
      if (!(Number(v.requiredDays) > 0 && Number(v.earnedDays) > 0)) return;
      const body = versionBody({ ...v, effectiveFrom: today() });
      delete body.effectiveFrom;
      rotationApi.simulate({ version: body, counts: Object.fromEntries(Object.entries(counts).map(([k, n]) => [k, Math.max(0, Math.floor(Number(n) || 0))])) })
        .then((r) => { setResult(r.data); setError(null); }).catch((e) => setError(e.message));
    }, 250);
    return () => clearTimeout(t);
  }, [v, counts]);
  const set = (k) => (e) => setV((x) => ({ ...x, [k]: e.target.value }));
  return (
    <section className={styles.card} aria-label="Policy simulator">
      <h3 className={styles.sectionTitle}>Policy simulator</h3>
      <p className={styles.meta}>Try a policy with hypothetical attendance. Nothing is saved and no balance changes.</p>
      <div className={styles.form}>
        <FormField label="Eligible days per cycle" htmlFor="s-req"><Input id="s-req" type="number" min="1" value={v.requiredDays} onChange={set("requiredDays")} /></FormField>
        <FormField label="Days earned per cycle" htmlFor="s-earn"><Input id="s-earn" type="number" min="0.5" step="0.5" value={v.earnedDays} onChange={set("earnedDays")} /></FormField>
        <FormField label="Maximum balance" htmlFor="s-max"><Input id="s-max" type="number" min="0.5" step="0.5" value={v.maxBalanceDays} onChange={set("maxBalanceDays")} /></FormField>
        {["PRESENT", "HALF_DAY", "PUBLIC_HOLIDAY"].map((k) => (
          <FormField key={k} label={`${CATEGORY_LABEL[k]} days worked`} htmlFor={`s-${k}`}><Input id={`s-${k}`} type="number" min="0" value={counts[k]} onChange={(e) => setCounts((c) => ({ ...c, [k]: e.target.value }))} /></FormField>
        ))}
      </div>
      {error && <p className={styles.error} role="alert">{error}</p>}
      {result && (
        <div className={styles.cards} aria-live="polite">
          <div className={styles.stat}><span className={styles.statValue}>{days(result.earnedDays)}</span><span className={styles.statLabel}>rotation earned</span></div>
          <div className={styles.stat}><span className={styles.statValue}>{result.cyclesCompleted}</span><span className={styles.statLabel}>cycles completed</span></div>
          <div className={styles.stat}><span className={styles.statValue}>{days(result.remainingDays)}</span><span className={styles.statLabel}>to the next cycle</span></div>
          {result.cappedDays > 0 && <div className={styles.stat}><span className={styles.statValue}>{days(result.cappedDays)}</span><span className={styles.statLabel}>not credited (cap)</span></div>}
        </div>
      )}
    </section>
  );
}

function Employees({ policies }) {
  const { hasPermission } = useAuth();
  const [setup, setSetup] = useState("");
  const [search, setSearch] = useState("");
  const [rows, setRows] = useState(null);
  const [error, setError] = useState(null);
  const [dialog, setDialog] = useState(null);
  const [selected, setSelected] = useState(new Set());
  const [bulkOpen, setBulkOpen] = useState(false);
  const canBulk = hasPermission("rotation.adjust");
  const toggle = (id) => setSelected((prev) => { const next = new Set(prev); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  const close = useCallback(() => setDialog(null), []);
  const load = useCallback(() => rotationApi.balances({ setup: setup || undefined, search: search || undefined }).then((r) => setRows(r.data)).catch((e) => setError(e.message)), [setup, search]);
  useEffect(() => {
    const t = setTimeout(load, 250);
    return () => clearTimeout(t);
  }, [load]);
  if (!hasPermission("rotation.view")) return <p className={styles.empty}>You need permission to view rotation balances.</p>;
  return (
    <section className={styles.section}>
      <div className={styles.filters}>
        <FormField label="Show" htmlFor="e-setup">
          <Select id="e-setup" value={setup} onChange={(e) => setSetup(e.target.value)}>
            <option value="">Everyone</option><option value="NOT_ENROLLED">No policy yet</option><option value="OPENING_PENDING">Opening balance pending</option>
            <option value="ACTIVE">Active</option><option value="RECONCILIATION">Needs reconciliation</option>
          </Select>
        </FormField>
        <FormField label="Search" htmlFor="e-search"><Input id="e-search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Name or Employee ID" /></FormField>
      </div>
      {error && <p className={styles.error} role="alert">{error}</p>}
      {!rows ? <LoadingState /> : (
        <div className={styles.tableWrap}>
          <table className={styles.table}>
            <thead><tr>{canBulk && <th><span className={styles.meta}>Select</span></th>}<th>Employee</th><th>Policy</th><th>Setup</th><th>Available</th><th>Accumulated</th><th>Expired</th><th>Next expiry</th><th /></tr></thead>
            <tbody>{rows.map((r) => (
              <tr key={r.employeeId}>
                {canBulk && <td>{r.setup === "ACTIVE" && <input type="checkbox" aria-label={`Select ${r.name}`} checked={selected.has(r.employeeId)} onChange={() => toggle(r.employeeId)} />}</td>}
                <td>{r.name} <span className={styles.meta}>{r.employeeCode}</span></td>
                <td>{r.policyName ?? "—"}{r.accrualFrom && <span className={styles.meta}> from {formatDate(r.accrualFrom)}</span>}</td>
                <td><StatusBadge tone={SETUP[r.setup][1]} label={SETUP[r.setup][0]} />
                  {r.reconciliationFlags > 0 && <StatusBadge tone="warning" label="Needs reconciliation" />}
                  {r.legacyDays !== 0 && r.setup !== "ACTIVE" && <span className={styles.meta}> legacy {days(r.legacyDays)}</span>}</td>
                <td>{r.setup === "ACTIVE" ? days(r.availableDays) : "—"}</td><td>{r.setup === "ACTIVE" ? days(r.earnedDays) : "—"}</td>
                <td>{r.setup === "ACTIVE" ? days(r.expiredDays) : "—"}</td><td>{r.nextExpiry ? formatDate(r.nextExpiry) : "—"}</td>
                <td className={styles.rowActions}>
                  {hasPermission("rotation.assign") && <Button variant="secondary" onClick={() => setDialog({ kind: "enroll", row: r })}>{r.policyName ? "Change policy" : "Assign policy"}</Button>}
                  {r.setup === "OPENING_PENDING" && hasPermission("rotation.opening_balance.manage") && <Button onClick={() => setDialog({ kind: "opening", row: r })}>Confirm opening balance</Button>}
                  {r.setup === "ACTIVE" && hasPermission("rotation.adjust") && <Button variant="secondary" onClick={() => setDialog({ kind: "adjust", row: r })}>Adjust</Button>}
                  {r.reconciliationFlags > 0 && hasPermission("rotation.adjust") && <Button variant="secondary" onClick={() => setDialog({ kind: "reconcile", row: r })}>Reconcile</Button>}
                </td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      )}
      {canBulk && rows?.length > 0 && (
        <p><Button variant="secondary" disabled={!selected.size} onClick={() => setBulkOpen(true)}>Adjust selected ({selected.size})</Button></p>
      )}
      {bulkOpen && (
        <BulkAdjustDialog
          open
          title="Adjust rotation balances"
          employees={(rows ?? []).filter((r) => selected.has(r.employeeId))}
          onClose={() => setBulkOpen(false)}
          onRun={(body) => rotationApi.bulkAdjust(body).then((r) => r.data)}
          onApplied={() => { setSelected(new Set()); load(); }}
        />
      )}
      {dialog && <EmployeeDialog dialog={dialog} policies={policies} onClose={close} onDone={load} />}
    </section>
  );
}

const TITLE = { enroll: "Assign rotation policy", opening: "Confirm opening balance", adjust: "Adjust rotation balance", reconcile: "Reconcile after attendance correction" };
const EMPTY_LOT = { days: "", earnedOn: today(), expiresOn: "", source: "", reason: "" };

function EmployeeDialog({ dialog, policies, onClose, onDone }) {
  const { row } = dialog;
  const usable = policies.filter((p) => p.is_active && p.currentVersion);
  const [policyId, setPolicyId] = useState(usable[0]?.id ?? "");
  const [from, setFrom] = useState(today());
  const [reason, setReason] = useState("");
  const [lots, setLots] = useState([]);
  const [adj, setAdj] = useState({ days: "", effectiveDate: today(), expiresOn: "" });
  const [ledger, setLedger] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (dialog.kind === "reconcile") rotationApi.ledger(row.employeeId).then((r) => setLedger(r.data)).catch((e) => setError(e.message));
  }, [dialog.kind, row.employeeId]);

  async function run(fn) {
    setBusy(true);
    setError(null);
    try {
      await fn();
      await onDone();
      onClose();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  const lotsValid = lots.every((l) => Number(l.days) > 0 && l.earnedOn && l.source.trim().length >= 2 && l.reason.trim().length >= 3);
  const total = lots.reduce((s, l) => s + (Number(l.days) || 0), 0);
  return (
    <Dialog open onClose={onClose} title={`${TITLE[dialog.kind]} — ${row.name}`} labelledBy="rot-emp-title">
      <div className={styles.dialogBody}>
        {dialog.kind === "enroll" && (
          <div className={styles.form}>
            <FormField label="Policy" htmlFor="en-policy"><Select id="en-policy" value={policyId} onChange={(e) => setPolicyId(e.target.value)}>{usable.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</Select></FormField>
            <FormField label="Count attendance from" htmlFor="en-from"><Input id="en-from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></FormField>
            <FormField label="Reason" htmlFor="en-reason"><Textarea id="en-reason" maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} /></FormField>
            {usable.find((p) => p.id === policyId) && <p className={[styles.meta, styles.wide].join(" ")}>{explain(usable.find((p) => p.id === policyId).currentVersion)}</p>}
            {row.setup !== "ACTIVE" && <p className={[styles.notice, styles.wide].join(" ")}>Nothing accrues until the opening balance is confirmed (zero is fine).</p>}
          </div>
        )}
        {dialog.kind === "opening" && (
          <>
            <p className={styles.meta}>Record each unused balance with its real earned date and expiry. If the employee starts with nothing, confirm with no rows. This switches on attendance-based accrual and can't be repeated; later corrections are audited adjustments.</p>
            <div className={styles.lots}>
              {lots.map((l, i) => {
                const set = (k) => (e) => setLots((ls) => ls.map((x, j) => (j === i ? { ...x, [k]: e.target.value } : x)));
                return (
                  <div key={i} className={styles.lot}>
                    <FormField label="Days" htmlFor={`ol-d${i}`}><Input id={`ol-d${i}`} type="number" min="0.5" step="0.5" value={l.days} onChange={set("days")} /></FormField>
                    <FormField label="Earned on" htmlFor={`ol-e${i}`}><Input id={`ol-e${i}`} type="date" value={l.earnedOn} onChange={set("earnedOn")} /></FormField>
                    <FormField label="Expires on (blank = never)" htmlFor={`ol-x${i}`}><Input id={`ol-x${i}`} type="date" value={l.expiresOn} onChange={set("expiresOn")} /></FormField>
                    <FormField label="Source" htmlFor={`ol-s${i}`}><Input id={`ol-s${i}`} maxLength={200} value={l.source} onChange={set("source")} /></FormField>
                    <FormField label="Reason" htmlFor={`ol-r${i}`}><Input id={`ol-r${i}`} maxLength={500} value={l.reason} onChange={set("reason")} /></FormField>
                    <Button variant="secondary" onClick={() => setLots((ls) => ls.filter((_, j) => j !== i))}>Remove</Button>
                  </div>
                );
              })}
            </div>
            <div className={styles.formActions}><Button variant="secondary" onClick={() => setLots((ls) => [...ls, EMPTY_LOT])}>Add a balance</Button></div>
            <p className={styles.notice}>Opening balance: {days(total)}{lots.length === 0 ? " (starts with nothing)" : ""}.</p>
          </>
        )}
        {dialog.kind === "adjust" && (
          <div className={styles.form}>
            <p className={[styles.meta, styles.wide].join(" ")}>Available now: {days(row.availableDays)}. A deduction can't take the balance below zero.</p>
            <FormField label="Days (+ add, − deduct)" htmlFor="ad-days"><Input id="ad-days" type="number" step="0.5" value={adj.days} onChange={(e) => setAdj({ ...adj, days: e.target.value })} /></FormField>
            <FormField label="Effective date" htmlFor="ad-eff"><Input id="ad-eff" type="date" value={adj.effectiveDate} onChange={(e) => setAdj({ ...adj, effectiveDate: e.target.value })} /></FormField>
            {Number(adj.days) > 0 && <FormField label="Expires on (blank = never)" htmlFor="ad-exp"><Input id="ad-exp" type="date" value={adj.expiresOn} onChange={(e) => setAdj({ ...adj, expiresOn: e.target.value })} /></FormField>}
            <FormField label="Reason (required)" htmlFor="ad-reason"><Textarea id="ad-reason" maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} /></FormField>
          </div>
        )}
        {dialog.kind === "reconcile" && (
          !ledger ? <LoadingState /> : (
            <>
              <p className={styles.meta}>An attendance correction undid a completed cycle whose days were already used. Decide what to do (for example, an adjustment), then record your decision here.</p>
              <ul className={styles.list}>
                {ledger.lots.filter((l) => l.needsReconciliation).map((l) => (
                  <li key={l.id} className={styles.row}>
                    <span className={styles.rowMain}><span className={styles.rowTitle}>{days(l.days)} earned {formatDate(l.earnedOn)}</span><span className={styles.meta}>{l.reconciliationNote}</span></span>
                    <Button loading={busy} disabled={reason.trim().length < 3} onClick={() => run(() => rotationApi.resolve(l.id, reason.trim()))}>Mark resolved</Button>
                  </li>
                ))}
              </ul>
              <FormField label="Decision (required)" htmlFor="rc-note"><Textarea id="rc-note" maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} /></FormField>
            </>
          )
        )}
        {error && <p className={styles.error} role="alert">{error}</p>}
        <div className={styles.dialogActions}>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          {dialog.kind === "enroll" && <Button loading={busy} disabled={!policyId || reason.trim().length < 3} onClick={() => run(() => rotationApi.enroll(row.employeeId, { policyId, accrualFrom: from, reason: reason.trim() }))}>Assign</Button>}
          {dialog.kind === "opening" && <Button loading={busy} disabled={!lotsValid} onClick={() => run(() => rotationApi.confirmOpening(row.employeeId, { confirm: true,
            lots: lots.map((l) => ({ days: Number(l.days), earnedOn: l.earnedOn, expiresOn: l.expiresOn || null, source: l.source.trim(), reason: l.reason.trim() })) }))}>Confirm {days(total)}</Button>}
          {dialog.kind === "adjust" && <Button loading={busy} disabled={!Number(adj.days) || reason.trim().length < 3} onClick={() => run(() => rotationApi.adjust(row.employeeId,
            { days: Number(adj.days), reason: reason.trim(), effectiveDate: adj.effectiveDate, ...(Number(adj.days) > 0 && adj.expiresOn ? { expiresOn: adj.expiresOn } : {}) }))}>Save adjustment</Button>}
        </div>
      </div>
    </Dialog>
  );
}
