// V2.1: security and administrative-activity monitoring (read-only).
import { useEffect, useState } from "react";
import { apiClient } from "../../core/api/client.js";
import { ErrorState, LoadingState, EmptyState } from "../../shared/components/StatePanel.jsx";
import { KpiCard } from "../../shared/components/KpiCard.jsx";
import { formatDateTime } from "../../shared/utilities/datetime.js";
import { formatEnumLabel } from "../../shared/utilities/format.js";
import styles from "./CmsPage.module.css";

export function SecurityMonitoringPanel() {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  useEffect(() => { apiClient.get("/cms/security-monitoring").then((r) => setData(r.data)).catch((e) => setError(e.message)); }, []);
  if (error) return <ErrorState message={error} />;
  if (!data) return <LoadingState />;
  const a = data.accounts;
  return (
    <>
      <p>{data.scope === "site" ? "Your site only." : "Whole company."} {data.signInThrottle}</p>
      <div className={styles.cards}>
        <KpiCard label="Active accounts" value={a.active} tone="success" />
        <KpiCard label="Inactive accounts" value={a.inactive} />
        <KpiCard label="Must change password" value={a.must_change_password} tone={a.must_change_password ? "warning" : "neutral"} />
        <KpiCard label="Not signed in for 90 days" value={a.dormant_90_days} tone={a.dormant_90_days ? "warning" : "neutral"} />
      </div>
      <section className={styles.panel}>
        <h2>Privileged accounts</h2>
        {data.privileged.length === 0 ? <p>None in scope.</p> : data.privileged.map((p) => (
          <p key={p.role}>{formatEnumLabel(p.role)}: {p.holders} active{p.without_mfa ? ` · ${p.without_mfa} without an authenticator` : " · all use an authenticator"}</p>
        ))}
      </section>
      <section className={styles.panel}>
        <h2>Temporary access ending within 7 days</h2>
        {data.expiringAccess.length === 0 ? <p>None.</p> : data.expiringAccess.map((x, i) => (
          <p key={i}>{x.full_name}: {x.kind === "bundle" ? "bundle" : "permission"} {x.grant_code} until {formatDateTime(x.expires_at)}</p>
        ))}
      </section>
      <section className={styles.panel}>
        <h2>Security events, last 30 days</h2>
        {data.events30Days.length === 0 ? <p>None.</p> : data.events30Days.map((e) => <p key={e.action}>{formatEnumLabel(e.action)}: {e.n}</p>)}
      </section>
      <section className={styles.panel}>
        <h2>Blocked privilege-escalation attempts</h2>
        {data.escalationAttempts.length === 0 ? <EmptyState title="No attempts" message="No blocked attempts in the last 30 days." /> : data.escalationAttempts.map((e, i) => (
          <p key={i}>{formatDateTime(e.created_at)} · {e.actor_name ?? "Unknown"} · {e.attempted_action ? formatEnumLabel(e.attempted_action) : "governance action"}</p>
        ))}
      </section>
      <section className={styles.panel}>
        <h2>Recent account and access administration</h2>
        {data.recentActivity.length === 0 ? <p>None.</p> : data.recentActivity.map((e, i) => (
          <p key={i}>{formatDateTime(e.created_at)} · {formatEnumLabel(e.action)} · by {e.actor_name ?? "System"}{e.target_name ? ` · for ${e.target_name}` : ""}</p>
        ))}
      </section>
    </>
  );
}
