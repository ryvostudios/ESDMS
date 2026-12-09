import { Link } from "react-router-dom";
import { useWidgetData } from "../../core/dashboard/use-widget-data.js";
import { WidgetState } from "../../core/dashboard/WidgetFrame.jsx";
import styles from "../../core/dashboard/Dashboard.module.css";
import { formatDate } from "../../shared/utilities/datetime.js";
import { days, explain, rotationApi } from "./api.js";

// Employee: real rotation figures, or a setup-pending note — never invented.
export function MyRotationWidget() {
  const state = useWidgetData(() => rotationApi.mine().then((r) => r.data.entitlement));
  return (
    <WidgetState state={state}>
      {(e) => {
        if (!e || e.setup !== "ACTIVE") {
          return <p className={styles.notice}>{e?.setup === "OPENING_PENDING" ? "HR still needs to confirm your starting rotation balance." : "Your rotation entitlement hasn't been set up yet."}</p>;
        }
        const b = e.balance;
        const p = e.progress;
        return (
          <>
            <div className={styles.stats}>
              <div className={styles.stat}><span className={styles.statValue}>{days(b.available)}</span><span className={styles.statLabel}>available</span></div>
              <div className={styles.stat}><span className={styles.statValue}>{days(b.reserved)}</span><span className={styles.statLabel}>booked</span></div>
              <div className={styles.stat}><span className={styles.statValue}>{days(b.earned)}</span><span className={styles.statLabel}>accumulated</span></div>
            </div>
            {p ? (
              <>
                <div className={styles.progress} role="progressbar" aria-label="Progress to your next rotation entitlement" aria-valuemin={0} aria-valuemax={p.requiredDays} aria-valuenow={p.progressDays}>
                  <span style={{ width: `${Math.min(100, (p.progressDays / p.requiredDays) * 100)}%` }} />
                </div>
                <span className={styles.meta}>{days(p.progressDays)} of {days(p.requiredDays)} toward the next entitlement · {days(p.remainingDays)} to go</span>
              </>
            ) : <p className={styles.warning}>Counting from attendance is paused; your earned days are safe.</p>}
            {b.nextExpiry && <p className={styles.warning}>{days(b.nextExpiry.days)} expire on {formatDate(b.nextExpiry.date)} (used first).</p>}
            <p className={styles.meta}>{explain(e.version)}</p>
            <div className={styles.links}><Link className={styles.link} to="/workforce/me?tab=Rotation">Rotation details</Link></div>
          </>
        );
      }}
    </WidgetState>
  );
}
