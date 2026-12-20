import { useCallback, useEffect, useState } from "react";
import { useAuth } from "../../../core/auth/AuthContext.jsx";
import { Button } from "../../../shared/components/Button.jsx";
import { Dialog } from "../../../shared/components/Dialog.jsx";
import { FormField, Input, Select, Textarea } from "../../../shared/components/FormField.jsx";
import { ErrorState, LoadingState } from "../../../shared/components/StatePanel.jsx";
import { StatusBadge } from "../../../shared/components/StatusBadge.jsx";
import { formatDate } from "../../../shared/utilities/datetime.js";
import { downloadBlob } from "../../../shared/utilities/download.js";
import { ImportPanel, ReportList } from "../../../shared/components/WorkbookPanels.jsx";
import { BulkAdjustDialog } from "../../../shared/components/BulkAdjustDialog.jsx";
import { leaveApi } from "../api.js";
import { WEEKDAYS, days, describeRules } from "../leave-format.js";
import styles from "../Leave.module.css";

const TABS = [
  ["categories", "Categories and rules", ["leave.manage"]],
  ["allocation", "Allocate entitlement", ["leave.allocate"]],
  ["balances", "Balances", ["leave.view", "leave.allocate", "leave.adjust"]],
  ["opening", "Opening balances", ["leave.opening_balance.manage"]],
  ["reminders", "Reminders", ["leave.manage"]],
  ["reports", "Reports", ["leave.export"]],
];
const today = () => new Date().toISOString().slice(0, 10);

// HR leave administration. Nothing here assumes a company policy: every
// allowance, basis and rule is entered by HR and versioned.
export function LeaveAdminPage() {
  const { hasPermission } = useAuth();
  const tabs = TABS.filter(([, , perms]) => hasPermission(...perms));
  const [tab, setTab] = useState(tabs[0]?.[0]);
  const [types, setTypes] = useState(null);
  const [error, setError] = useState(null);
  const load = useCallback(() => leaveApi.types().then((r) => setTypes(r.data)).catch((e) => setError(e.message)), []);
  useEffect(() => {
    load();
  }, [load]);

  return (
    <div className={styles.page}>
      <div className={styles.header}>
        <h1 className={styles.title}>Leave administration</h1>
        <nav className={styles.tabs} aria-label="Leave administration sections">
          {tabs.map(([key, label]) => (
            <button key={key} type="button" className={[styles.tab, tab === key ? styles.tabActive : ""].join(" ")} aria-current={tab === key} onClick={() => setTab(key)}>{label}</button>
          ))}
        </nav>
      </div>
      {error && <ErrorState message={error} onRetry={load} />}
      {!types && !error && <LoadingState />}
      {types && tab === "categories" && <Categories types={types} onChanged={load} />}
      {types && tab === "allocation" && <Allocation types={types} />}
      {types && tab === "balances" && <Balances types={types} />}
      {types && tab === "opening" && <Opening />}
      {tab === "reminders" && <Reminders />}
      {tab === "reports" && <Reports types={types ?? []} />}
    </div>
  );
}

const EMPTY_RULES = { metered: true, annualAllowanceDays: "", allocationBasis: "CALENDAR_YEAR", dayCounting: "CALENDAR", weeklyOffDays: [], excludePublicHolidays: false,
  halfDayAllowed: false, paid: true, requiresDocument: false, requiresReason: false, carryForward: true, expiryMonths: "12", notes: "" };

function rulesBody(r) {
  return { metered: r.metered, annualAllowanceDays: r.metered ? Number(r.annualAllowanceDays) : null, allocationBasis: r.allocationBasis, dayCounting: r.dayCounting,
    weeklyOffDays: r.dayCounting === "WORKING" ? r.weeklyOffDays : [], excludePublicHolidays: r.dayCounting === "WORKING" && r.excludePublicHolidays,
    halfDayAllowed: r.halfDayAllowed, paid: r.paid, requiresDocument: r.requiresDocument, requiresReason: r.requiresReason, carryForward: r.carryForward,
    expiryMonths: r.expiryMonths === "" ? null : Number(r.expiryMonths), ...(r.notes.trim() ? { notes: r.notes.trim() } : {}) };
}

function RulesFields({ rules, set }) {
  const toggle = (k) => (e) => set({ [k]: e.target.checked });
  return (
    <>
      <FormField label="Balance" htmlFor="r-metered">
        <Select id="r-metered" value={rules.metered ? "yes" : "no"} onChange={(e) => set({ metered: e.target.value === "yes" })}>
          <option value="yes">Limited by an allowance</option>
          <option value="no">Not limited (e.g. unpaid leave)</option>
        </Select>
      </FormField>
      {rules.metered && <FormField label="Days per year" htmlFor="r-allow" hint="Enter your company's figure. D-SET doesn't assume one."><Input id="r-allow" type="number" min="0" step="0.5" value={rules.annualAllowanceDays} onChange={(e) => set({ annualAllowanceDays: e.target.value })} /></FormField>}
      {rules.metered && (
        <FormField label="Year basis" htmlFor="r-basis">
          <Select id="r-basis" value={rules.allocationBasis} onChange={(e) => set({ allocationBasis: e.target.value })}>
            <option value="CALENDAR_YEAR">Calendar year (1 Jan)</option>
            <option value="ANNIVERSARY">Joining anniversary</option>
          </Select>
        </FormField>
      )}
      <FormField label="Count" htmlFor="r-count">
        <Select id="r-count" value={rules.dayCounting} onChange={(e) => set({ dayCounting: e.target.value })}>
          <option value="CALENDAR">Calendar days</option>
          <option value="WORKING">Working days only</option>
        </Select>
      </FormField>
      {rules.dayCounting === "WORKING" && (
        <fieldset className={styles.wide}>
          <legend className={styles.meta}>Weekly off days (not counted)</legend>
          {WEEKDAYS.map(([n, l]) => (
            <label key={n} className={styles.check}><input type="checkbox" checked={rules.weeklyOffDays.includes(n)}
              onChange={(e) => set({ weeklyOffDays: e.target.checked ? [...rules.weeklyOffDays, n] : rules.weeklyOffDays.filter((x) => x !== n) })} /> {l}</label>
          ))}
          <label className={styles.check}><input type="checkbox" checked={rules.excludePublicHolidays} onChange={toggle("excludePublicHolidays")} /> Don't count public holidays</label>
        </fieldset>
      )}
      {rules.metered && <label className={styles.check}><input type="checkbox" checked={rules.carryForward} onChange={toggle("carryForward")} /> Unused days carry forward</label>}
      {rules.metered && rules.carryForward && <FormField label="Expire after (months)" htmlFor="r-exp" hint="Blank = never. Suggested: 12."><Input id="r-exp" type="number" min="1" max="120" value={rules.expiryMonths} onChange={(e) => set({ expiryMonths: e.target.value })} /></FormField>}
      <label className={styles.check}><input type="checkbox" checked={rules.halfDayAllowed} onChange={toggle("halfDayAllowed")} /> Half days allowed</label>
      <label className={styles.check}><input type="checkbox" checked={rules.paid} onChange={toggle("paid")} /> Paid</label>
      <label className={styles.check}><input type="checkbox" checked={rules.requiresReason} onChange={toggle("requiresReason")} /> Employee must give a reason</label>
      <label className={styles.check}><input type="checkbox" checked={rules.requiresDocument} onChange={toggle("requiresDocument")} /> Supporting document required</label>
    </>
  );
}

function Categories({ types, onChanged }) {
  const [editing, setEditing] = useState(null); // { typeId|null }
  const close = useCallback(() => setEditing(null), []);
  const [error, setError] = useState(null);
  return (
    <section className={styles.section}>
      <div className={styles.formActions}><Button onClick={() => setEditing({ typeId: null })}>New leave category</Button></div>
      {error && <p className={styles.error} role="alert">{error}</p>}
      <ul className={styles.list}>
        {types.map((t) => (
          <li key={t.id} className={styles.row}>
            <span className={styles.rowMain}>
              <span className={styles.rowTitle}>{t.name}</span>
              <span className={styles.meta}>{describeRules(t.currentVersion)}</span>
              {t.versions?.length > 1 && <span className={styles.meta}>{t.versions.length} rule versions — earlier versions stay attached to the requests that used them.</span>}
            </span>
            <StatusBadge tone={t.is_active ? "success" : "neutral"} label={t.is_active ? "Active" : "Archived"} />
            <span className={styles.rowActions}>
              {t.is_active && <Button variant="secondary" onClick={() => setEditing({ typeId: t.id, name: t.name, current: t.currentVersion })}>Change rules</Button>}
              <Button variant="secondary" onClick={async () => { try { await leaveApi.updateType(t.id, { isActive: !t.is_active }); await onChanged(); } catch (e) { setError(e.message); } }}>{t.is_active ? "Archive" : "Restore"}</Button>
            </span>
          </li>
        ))}
      </ul>
      {editing && <CategoryDialog editing={editing} onClose={close} onSaved={onChanged} />}
    </section>
  );
}

function CategoryDialog({ editing, onClose, onSaved }) {
  const c = editing.current;
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [effectiveFrom, setEffectiveFrom] = useState(today());
  const [rules, setRules] = useState(c ? { ...EMPTY_RULES, ...c, annualAllowanceDays: c.annualAllowanceDays ?? "", expiryMonths: c.expiryMonths ?? "", notes: "" } : EMPTY_RULES);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const preview = { ...rulesBody(rules), effectiveFrom };

  async function save(e) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (editing.typeId) await leaveApi.addVersion(editing.typeId, preview);
      else await leaveApi.createType({ name: name.trim(), ...(description.trim() ? { description: description.trim() } : {}), version: preview });
      await onSaved();
      onClose();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open onClose={onClose} title={editing.typeId ? `New rules for ${editing.name}` : "New leave category"} labelledBy="leave-cat-title">
      <form className={styles.dialogBody} onSubmit={save}>
        <div className={styles.form}>
          {!editing.typeId && <FormField label="Name" htmlFor="c-name"><Input id="c-name" maxLength={100} value={name} onChange={(e) => setName(e.target.value)} /></FormField>}
          {!editing.typeId && <FormField label="Description" htmlFor="c-desc"><Textarea id="c-desc" maxLength={500} value={description} onChange={(e) => setDescription(e.target.value)} /></FormField>}
          <FormField label="Rules take effect on" htmlFor="c-from" hint="Today or later. Earlier requests keep the rules they were made under."><Input id="c-from" type="date" min={today()} value={effectiveFrom} onChange={(e) => setEffectiveFrom(e.target.value)} /></FormField>
          <RulesFields rules={rules} set={(patch) => setRules((r) => ({ ...r, ...patch }))} />
        </div>
        <p className={styles.notice} aria-live="polite"><strong>Preview:</strong> {describeRules({ ...preview, annualAllowanceDays: preview.annualAllowanceDays })}</p>
        {error && <p className={styles.error} role="alert">{error}</p>}
        <div className={styles.dialogActions}>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" loading={busy} disabled={!editing.typeId && !name.trim()}>Save</Button>
        </div>
      </form>
    </Dialog>
  );
}

function Allocation({ types }) {
  const metered = types.filter((t) => t.is_active && t.currentVersion?.metered);
  const [typeId, setTypeId] = useState(metered[0]?.id ?? "");
  const [periodDate, setPeriodDate] = useState(today());
  const [preview, setPreview] = useState(null);
  const [message, setMessage] = useState(null);
  const [busy, setBusy] = useState(false);
  const run = async (apply) => {
    setBusy(true);
    setMessage(null);
    try {
      const body = { leaveTypeId: typeId, periodDate };
      const r = apply ? await leaveApi.allocationApply(body) : await leaveApi.allocationPreview(body);
      setPreview(r.data.rows);
      if (apply) setMessage({ ok: `Allocated to ${r.data.created} employee(s). Already-allocated employees were skipped.` });
    } catch (e) {
      setMessage({ error: e.message });
    } finally {
      setBusy(false);
    }
  };
  if (!metered.length) return <p className={styles.empty}>No limited-balance category is configured yet. Create one under Categories and rules first.</p>;
  const LABEL = { WILL_ALLOCATE: ["Will allocate", "info"], ALREADY_ALLOCATED: ["Already allocated", "success"], SKIPPED: ["Skipped", "neutral"], ZERO_ALLOWANCE: ["Allowance is 0", "neutral"] };
  return (
    <section className={styles.section}>
      <div className={styles.form}>
        <FormField label="Category" htmlFor="a-type"><Select id="a-type" value={typeId} onChange={(e) => { setTypeId(e.target.value); setPreview(null); }}>{metered.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</Select></FormField>
        <FormField label="Year containing" htmlFor="a-date" hint="The entitlement year (calendar or anniversary) that contains this date."><Input id="a-date" type="date" value={periodDate} onChange={(e) => { setPeriodDate(e.target.value); setPreview(null); }} /></FormField>
        <div className={styles.formActions}>
          <Button variant="secondary" loading={busy} onClick={() => run(false)}>Preview</Button>
          <Button loading={busy} disabled={!preview?.some((r) => r.status === "WILL_ALLOCATE")} onClick={() => run(true)}>Allocate</Button>
        </div>
      </div>
      {message?.ok && <p className={styles.success} role="status">{message.ok}</p>}
      {message?.error && <p className={styles.error} role="alert">{message.error}</p>}
      {preview && (
        <div className={styles.tableWrap}>
          <table className={styles.table}>
            <thead><tr><th>Employee</th><th>Year starts</th><th>Days</th><th>Expires</th><th>Status</th></tr></thead>
            <tbody>{preview.map((r) => (
              <tr key={r.employeeId}><td>{r.name} <span className={styles.meta}>{r.employeeCode}</span></td><td>{formatDate(r.periodStart)}</td><td>{days(r.days)}</td>
                <td>{r.expiresOn ? formatDate(r.expiresOn) : "Never"}</td><td><StatusBadge tone={LABEL[r.status][1]} label={LABEL[r.status][0]} />{r.note && <span className={styles.meta}> {r.note}</span>}</td></tr>
            ))}</tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function Balances({ types }) {
  const { hasPermission } = useAuth();
  const metered = types.filter((t) => t.currentVersion?.metered);
  const [typeId, setTypeId] = useState(metered[0]?.id ?? "");
  const [search, setSearch] = useState("");
  const [rows, setRows] = useState(null);
  const [error, setError] = useState(null);
  const [dialog, setDialog] = useState(null);
  const [selected, setSelected] = useState(new Set());
  const [bulkOpen, setBulkOpen] = useState(false);
  const close = useCallback(() => setDialog(null), [setDialog]);
  const canBulk = hasPermission("leave.adjust");
  const toggle = (id) => setSelected((prev) => { const next = new Set(prev); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  const load = useCallback(() => (typeId ? leaveApi.balances({ leaveTypeId: typeId, search: search || undefined }).then((r) => setRows(r.data)).catch((e) => setError(e.message)) : Promise.resolve()), [typeId, search]);
  useEffect(() => {
    const t = setTimeout(load, 250);
    return () => clearTimeout(t);
  }, [load]);
  if (!metered.length) return <p className={styles.empty}>No limited-balance category is configured yet.</p>;
  return (
    <section className={styles.section}>
      <div className={styles.filters}>
        <FormField label="Category" htmlFor="b-type"><Select id="b-type" value={typeId} onChange={(e) => setTypeId(e.target.value)}>{metered.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</Select></FormField>
        <FormField label="Search" htmlFor="b-search"><Input id="b-search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Name or Employee ID" /></FormField>
      </div>
      {error && <p className={styles.error} role="alert">{error}</p>}
      {!rows ? <LoadingState /> : (
        <div className={styles.tableWrap}>
          <table className={styles.table}>
            <thead><tr>{canBulk && <th><span className={styles.meta}>Select</span></th>}<th>Employee</th><th>Granted</th><th>Available</th><th>Awaiting decision</th><th>Expired</th><th>Next expiry</th><th /></tr></thead>
            <tbody>{rows.map((r) => (
              <tr key={r.employeeId}>{canBulk && <td><input type="checkbox" aria-label={`Select ${r.name}`} checked={selected.has(r.employeeId)} onChange={() => toggle(r.employeeId)} /></td>}<td>{r.name} <span className={styles.meta}>{r.employeeCode}</span></td><td>{days(r.earnedDays)}</td><td>{days(r.availableDays)}</td>
                <td>{days(r.pendingDays)}</td><td>{days(r.expiredDays)}</td><td>{r.nextExpiry ? formatDate(r.nextExpiry) : "—"}</td>
                <td className={styles.rowActions}>
                  {hasPermission("leave.adjust") && <Button variant="secondary" onClick={() => setDialog({ kind: "adjust", row: r })}>Adjust</Button>}
                  {hasPermission("leave.opening_balance.manage") && <Button variant="secondary" onClick={() => setDialog({ kind: "opening", row: r })}>Opening balance</Button>}
                </td></tr>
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
          title="Adjust leave balances"
          employees={(rows ?? []).filter((r) => selected.has(r.employeeId))}
          onClose={() => setBulkOpen(false)}
          onRun={(body) => leaveApi.bulkAdjust({ ...body, leaveTypeId: typeId }).then((r) => r.data)}
          onApplied={() => { setSelected(new Set()); load(); }}
        />
      )}
      {dialog && <BalanceDialog dialog={dialog} typeId={typeId} onClose={close} onDone={load} />}
    </section>
  );
}

function BalanceDialog({ dialog, typeId, onClose, onDone }) {
  const [f, setF] = useState({ days: "", reason: "", effectiveDate: today(), earnedOn: today(), expiresOn: "", source: "" });
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.value }));
  const adjust = dialog.kind === "adjust";
  async function save(e) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (adjust) await leaveApi.adjust(dialog.row.employeeId, { leaveTypeId: typeId, days: Number(f.days), reason: f.reason.trim(), effectiveDate: f.effectiveDate, ...(f.expiresOn ? { expiresOn: f.expiresOn } : {}) });
      else await leaveApi.openingBalance(dialog.row.employeeId, { leaveTypeId: typeId, lots: [{ days: Number(f.days), earnedOn: f.earnedOn, expiresOn: f.expiresOn || null, source: f.source.trim(), reason: f.reason.trim() }] });
      await onDone();
      onClose();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog open onClose={onClose} title={`${adjust ? "Adjust balance" : "Record opening balance"} — ${dialog.row.name}`} labelledBy="leave-bal-title">
      <form className={styles.dialogBody} onSubmit={save}>
        <p className={styles.meta}>Available now: {days(dialog.row.availableDays)}</p>
        <div className={styles.form}>
          <FormField label={adjust ? "Days (+ to add, − to deduct)" : "Days"} htmlFor="d-days"><Input id="d-days" type="number" step="0.5" value={f.days} onChange={set("days")} /></FormField>
          {adjust ? <FormField label="Effective date" htmlFor="d-eff"><Input id="d-eff" type="date" value={f.effectiveDate} onChange={set("effectiveDate")} /></FormField>
            : <FormField label="Earned on" htmlFor="d-earned"><Input id="d-earned" type="date" value={f.earnedOn} onChange={set("earnedOn")} /></FormField>}
          {(!adjust || Number(f.days) > 0) && <FormField label="Expires on" htmlFor="d-exp" hint="Blank = never. D-SET doesn't invent one."><Input id="d-exp" type="date" value={f.expiresOn} onChange={set("expiresOn")} /></FormField>}
          {!adjust && <FormField label="Source" htmlFor="d-src"><Input id="d-src" maxLength={200} value={f.source} onChange={set("source")} placeholder="e.g. HR register 2026" /></FormField>}
          <FormField label="Reason (required)" htmlFor="d-reason"><Textarea id="d-reason" maxLength={500} value={f.reason} onChange={set("reason")} /></FormField>
        </div>
        {error && <p className={styles.error} role="alert">{error}</p>}
        <div className={styles.dialogActions}>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" loading={busy} disabled={!Number(f.days) || f.reason.trim().length < 3 || (!adjust && f.source.trim().length < 2)}>Save</Button>
        </div>
      </form>
    </Dialog>
  );
}

const Opening = () => <ImportPanel api={leaveApi} label="Import opening leave balances" />;

function Reminders() {
  const [s, setS] = useState(null);
  const [text, setText] = useState("");
  const [message, setMessage] = useState(null);
  useEffect(() => { leaveApi.settings().then((r) => { setS(r.data); setText(r.data.expiryReminderDays.join(", ")); }).catch((e) => setMessage({ error: e.message })); }, []);
  if (!s) return message?.error ? <p className={styles.error}>{message.error}</p> : <LoadingState />;
  async function save() {
    setMessage(null);
    try {
      const values = text.split(/[,\s]+/).filter(Boolean).map(Number);
      const r = await leaveApi.saveSettings({ expiryReminderDays: values, upcomingAbsenceReminders: s.upcomingAbsenceReminders, revision: s.revision });
      setS(r.data);
      setMessage({ ok: "Saved." });
    } catch (e) {
      setMessage({ error: e.message });
    }
  }
  return (
    <section className={styles.card}>
      <FormField label="Remind employees before entitlement expires (days)" htmlFor="rem-days" hint="Comma-separated, e.g. 30, 7, 1. Leave empty for no reminders. Applies to leave and rotation.">
        <Input id="rem-days" value={text} onChange={(e) => setText(e.target.value)} />
      </FormField>
      <label className={styles.check}><input type="checkbox" checked={s.upcomingAbsenceReminders} onChange={(e) => setS({ ...s, upcomingAbsenceReminders: e.target.checked })} /> Remind employees the day before approved time off, and tell HR when someone is due back</label>
      <p className={styles.meta}>Reminders run inside D-SET while it's online. A dependable external scheduler comes later (Phase 8).</p>
      {message?.ok && <p className={styles.success} role="status">{message.ok}</p>}
      {message?.error && <p className={styles.error} role="alert">{message.error}</p>}
      <div className={styles.formActions}><Button onClick={save}>Save</Button></div>
    </section>
  );
}

function Reports({ types }) {
  const load = useCallback(() => leaveApi.reports(), []);
  return <ReportList load={load} types={types} download={async (key, params) => downloadBlob(await leaveApi.report(key, params), `leave_${key}.xlsx`)} />;
}
