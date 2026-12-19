import { useCallback, useEffect, useState } from "react";
import { ErrorState, LoadingState } from "../../../shared/components/StatePanel.jsx";
import { StatusBadge } from "../../../shared/components/StatusBadge.jsx";
import { formatDate } from "../../../shared/utilities/datetime.js";
import { days, explain, rotationApi } from "../api.js";
import styles from "../Rotation.module.css";

const SOURCE = { ACCRUAL: "Earned from attendance", OPENING_BALANCE: "Opening balance", ADJUSTMENT: "Adjustment by HR", ALLOCATION: "Allocation" };

// My Workforce → Rotation: real balances only. Until HR has assigned a
// policy and confirmed the opening balance, a setup-pending state is shown
// instead of any number.
export function MyRotationTab() {
  const [status, setStatus] = useState(null);
  const [ledger, setLedger] = useState(null);
  const [error, setError] = useState(null);
  const load = useCallback(async () => {
    setError(null);
    try {
      const s = await rotationApi.mine();
      setStatus(s.data);
      if (s.data.entitlement?.setup === "ACTIVE") setLedger((await rotationApi.myLedger()).data);
    } catch (e) {
      setError(e.message || "Unable to load your rotation.");
    }
  }, []);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, [load]);

  if (error) return <ErrorState message={error} onRetry={load} />;
  if (!status) return <LoadingState message="Loading your rotation…" />;
  const e = status.entitlement;
  if (!e || e.setup !== "ACTIVE") {
    return (
      <section className={styles.card}>
        <h3 className={styles.sectionTitle}>Rotation</h3>
        <p className={styles.notice}>
          {e?.setup === "OPENING_PENDING"
            ? `You're on the ${e.enrollment.policyName} policy. HR still needs to confirm your opening balance before rotation days are counted.`
            : "Your rotation entitlement hasn't been set up yet. HR will assign your rotation policy and confirm your starting balance."}
        </p>
        {e?.version && <p className={styles.meta}>{explain(e.version)}</p>}
        {e?.legacy?.entries > 0 && <p className={styles.meta}>Your earlier rotation records ({days(e.legacy.balanceDays)}) are kept and will be reconciled by HR.</p>}
      </section>
    );
  }
  const b = e.balance;
  const p = e.progress;
  const pct = p ? Math.min(100, (p.progressDays / p.requiredDays) * 100) : 0;
  const entries = ledger ? [
    ...ledger.lots.map((l) => ({ key: `l${l.id}`, date: l.earnedOn, title: SOURCE[l.sourceType], amount: l.reversedAt ? 0 : l.days,
      meta: [l.expiresOn ? `expires ${formatDate(l.expiresOn)}` : "no expiry", l.remainingDays && !l.reversedAt ? `${days(l.remainingDays)} unused` : null, l.reason].filter(Boolean).join(" · "),
      badge: l.reversedAt ? ["Reversed by a correction", "warning"] : l.needsReconciliation ? ["Being checked by HR", "warning"] : l.expiresOn && l.expiresOn <= new Date().toISOString().slice(0, 10) && l.remainingDays > 0 ? ["Expired", "neutral"] : null })),
    ...ledger.consumption.filter((c) => c.state === "ACTIVE").map((c) => ({ key: `c${c.id}`, date: c.absenceDate ?? c.createdAt?.slice(0, 10), title: c.requestId ? "Rotation day taken" : "Deducted by HR", amount: -c.days, meta: "" })),
  ].sort((x, y) => (y.date ?? "").localeCompare(x.date ?? "")) : [];

  return (
    <div className={styles.page}>
      {e.accrual?.state !== "ACTIVE" && (
        <p className={styles.warning}>Rotation days aren't being counted from attendance right now because {e.accrual.state === "PAUSED_ATTENDANCE_UNAVAILABLE" ? "Attendance is unavailable" : "Rotation is restricted"}. Your earned days are safe, progress will show again once counting resumes, and any days finalized meanwhile are counted then.</p>
      )}
      {b.needsReconciliation > 0 && <p className={styles.notice}>HR is checking part of your balance after an attendance correction.</p>}
      <div className={styles.cards}>
        <div className={styles.card}><div className={styles.stat}><span className={styles.statValue}>{days(b.available)}</span><span className={styles.statLabel}>Available now</span></div></div>
        <div className={styles.card}><div className={styles.stat}><span className={styles.statValue}>{days(b.earned)}</span><span className={styles.statLabel}>Accumulated in total</span></div></div>
        <div className={styles.card}><div className={styles.stat}><span className={styles.statValue}>{days(b.reserved)}</span><span className={styles.statLabel}>Booked (upcoming)</span></div></div>
        <div className={styles.card}><div className={styles.stat}><span className={styles.statValue}>{days(b.used)}</span><span className={styles.statLabel}>Used</span></div></div>
        <div className={styles.card}><div className={styles.stat}><span className={styles.statValue}>{days(b.expired)}</span><span className={styles.statLabel}>Expired unused</span></div></div>
      </div>
      {p && (
        <section className={styles.card} aria-label="Progress to your next rotation">
          <div className={styles.progressHead}>
            <strong>Next rotation entitlement</strong>
            <span>{days(p.progressDays)} of {days(p.requiredDays)} · {days(p.remainingDays)} to go</span>
          </div>
          <div className={styles.progress} role="progressbar" aria-valuemin={0} aria-valuemax={p.requiredDays} aria-valuenow={p.progressDays} aria-label="Eligible days completed">
            <span style={{ width: `${pct}%` }} />
          </div>
          <span className={styles.meta}>{days(p.creditedDays)} counted since {formatDate(e.enrollment.accrualFrom)} · {p.completedCycles} entitlement(s) earned{p.lastFinalizedDate ? ` · attendance finalized up to ${formatDate(p.lastFinalizedDate)}` : ""}</span>
        </section>
      )}
      {b.nextExpiry && <p className={styles.warning}>{days(b.nextExpiry.days)} expire on {formatDate(b.nextExpiry.date)}. Days that expire soonest are always used first.</p>}
      <section className={styles.card}>
        <h3 className={styles.sectionTitle}>How your rotation is calculated</h3>
        <p className={styles.meta}>{explain(e.version)}</p>
        <p className={styles.meta}>Only finalized attendance counts. Drafts and unmarked days never earn rotation.</p>
      </section>
      <section className={styles.section}>
        <h3 className={styles.sectionTitle}>History</h3>
        {!entries.length && <p className={styles.empty}>Nothing yet.</p>}
        <ul className={styles.list}>
          {entries.map((x) => (
            <li key={x.key} className={styles.row}>
              <span className={styles.rowMain}><span className={styles.rowTitle}>{x.title}</span><span className={styles.meta}>{x.date ? formatDate(x.date) : ""}{x.meta ? ` · ${x.meta}` : ""}</span></span>
              {x.badge && <StatusBadge tone={x.badge[1]} label={x.badge[0]} />}
              <span className={styles.amount}>{x.amount > 0 ? "+" : ""}{days(x.amount)}</span>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
