import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { apiClient } from "../../core/api/client.js";
import { ErrorState, LoadingState } from "../../shared/components/StatePanel.jsx";
import { StatusBadge } from "../../shared/components/StatusBadge.jsx";
import { formatEnumLabel } from "../../shared/utilities/format.js";
import styles from "./OverviewPanel.module.css";

const STATE_LABEL = { ENABLED: "Enabled", READ_ONLY: "Read-only", MAINTENANCE: "Maintenance", DISABLED: "Disabled", NOT_IMPLEMENTED: "Not implemented" };
const TONE = { danger: "danger", warning: "warning", info: "info" };

// IT Administration → System overview. Shows only what the server reports
// right now; anything unverified or unbuilt says so.
export function OverviewPanel() {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    apiClient.get("/cms/overview").then((r) => active && setData(r.data)).catch((e) => active && setError(e.message));
    return () => {
      active = false;
    };
  }, []);

  if (error) return <ErrorState message={error} />;
  if (!data) return <LoadingState message="Checking the system…" />;
  const queued = (status) => data.notifications.queue.filter((row) => row.status === status).reduce((sum, row) => sum + row.n, 0);

  return (
    <div className={styles.wrap}>
      {data.warnings.length > 0 && (
        <section aria-labelledby="ov-warnings" className={styles.warnings}>
          <h2 id="ov-warnings" className={styles.heading}>Needs attention</h2>
          <ul>
            {data.warnings.map((w) => (
              <li key={w.text}><StatusBadge tone={TONE[w.level]} label={w.level === "danger" ? "Critical" : w.level === "warning" ? "Warning" : "Info"} /> {w.text}</li>
            ))}
          </ul>
        </section>
      )}
      <div className={styles.grid}>
        <Tile title="Database">
          <StatusBadge tone={data.database.ready ? "success" : "danger"} label={data.database.ready ? "Ready" : "Not ready"} />
          <p>Migration {data.database.latestMigration ?? "unknown"}</p>
          {data.database.latestMigration !== data.database.expectedMigration && <p>Expected {data.database.expectedMigration}</p>}
        </Tile>
        <Tile title="Application">
          <p>Backend {data.revision.backend} ({data.revision.environment})</p>
          <p>Frontend {import.meta.env.VITE_BUILD_REVISION || "development"}</p>
        </Tile>
        <Tile title="File storage">
          <p>{formatEnumLabel(data.storage.provider)} provider</p>
          <p className={styles.muted}>Connectivity isn't tested here. See <Link to="/cms/integrations">Integrations</Link>.</p>
        </Tile>
        <Tile title="Background jobs">
          <p>{queued("PENDING")} waiting · {queued("PROCESSING")} running</p>
          <p>{queued("FAILED") + queued("UNCERTAIN")} failed or uncertain</p>
          <p className={styles.muted}>WhatsApp: {data.notifications.whatsapp}</p>
        </Tile>
        <Tile title="Modules">
          <p>{Object.entries(data.modules.counts).map(([state, n]) => `${n} ${STATE_LABEL[state].toLowerCase()}`).join(" · ")}</p>
          <Link to="/cms/modules">Module Management</Link>
        </Tile>
        <Tile title="Privileged accounts">
          {data.privilegedAccounts.map((row) => (
            <p key={row.role}>{formatEnumLabel(row.role)}: {row.total} · {row.withMfa} with two-step verification</p>
          ))}
          <Link to="/cms/security">Password Recovery & MFA</Link>
        </Tile>
        <Tile title="Backups">
          <StatusBadge tone="neutral" label="Not implemented" />
          <p className={styles.muted}>Planned for V2 Phase 8. No automatic backups are running.</p>
        </Tile>
      </div>
      {data.securityEvents && (
        <section aria-labelledby="ov-security">
          <h2 id="ov-security" className={styles.heading}>Recent security activity</h2>
          {data.securityEvents.length === 0 ? <p className={styles.muted}>Nothing recorded yet.</p> : (
            <ul className={styles.events}>
              {data.securityEvents.map((event, index) => (
                <li key={index}>{formatEnumLabel(event.action)} · {event.actor}{event.target ? ` → ${event.target}` : ""} · {new Date(event.created_at).toLocaleString()}</li>
              ))}
            </ul>
          )}
          <Link to="/cms/audit">Open the Audit Center</Link>
        </section>
      )}
      <p className={styles.muted}>Checked {new Date(data.generatedAt).toLocaleString()}.</p>
    </div>
  );
}

function Tile({ title, children }) {
  return (
    <section className={styles.tile} aria-label={title}>
      <h3 className={styles.tileTitle}>{title}</h3>
      {children}
    </section>
  );
}
