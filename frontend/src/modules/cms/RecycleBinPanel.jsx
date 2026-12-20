import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Button } from "../../shared/components/Button.jsx";
import { ConfirmActionDialog } from "../../shared/components/ConfirmActionDialog.jsx";
import { EmptyState, ErrorState, LoadingState } from "../../shared/components/StatePanel.jsx";
import { formatDateTime } from "../../shared/utilities/datetime.js";
import * as api from "../workforce/api.js";
import styles from "./CmsPage.module.css";

// V2.1 Phase A: withdrawn employee documents. Nothing here is permanently
// deleted; restoring returns the version to the employee's documents.
export function RecycleBinPanel() {
  const [items, setItems] = useState(null);
  const [error, setError] = useState("");
  const [restoreTarget, setRestoreTarget] = useState(null);

  const load = useCallback(() => {
    api.listRecycleBin().then((r) => setItems(r.data)).catch((e) => setError(e.message));
  }, []);
  useEffect(() => { load(); }, [load]);

  if (error) return <ErrorState message={error} />;
  if (!items) return <LoadingState />;
  return (
    <>
      <p>
        Documents withdrawn because they were uploaded by mistake. Files are kept unchanged and can be restored.
        Withdrawn documents cannot be viewed or downloaded until restored. Permanent deletion follows approved
        retention policies (a later release).
      </p>
      {items.length === 0 && <EmptyState title="The Recycle Bin is empty" message="Withdrawn documents will appear here." />}
      <div className={styles.cards}>
        {items.map((item) => (
          <section className={styles.panel} key={item.id}>
            <h2>{item.summary?.documentTypeName} · v{item.summary?.version}</h2>
            <p>
              <Link to={`/workforce/employees/${item.employee_id}`}>{item.full_legal_name}</Link> · {item.employee_code}
            </p>
            <p className={styles.secondary}>{item.summary?.originalFilename}</p>
            <p>Reason: {item.reason}</p>
            <p className={styles.secondary}>Withdrawn by {item.deleted_by_name} · {formatDateTime(item.deleted_at)}</p>
            <Button variant="secondary" onClick={() => setRestoreTarget(item)}>Restore</Button>
          </section>
        ))}
      </div>
      <ConfirmActionDialog
        open={Boolean(restoreTarget)}
        onClose={() => setRestoreTarget(null)}
        title="Restore document"
        message={restoreTarget ? `Restore ${restoreTarget.summary?.documentTypeName} v${restoreTarget.summary?.version} for ${restoreTarget.full_legal_name}? It becomes visible and downloadable again.` : ""}
        confirmLabel="Restore"
        onConfirm={async () => { await api.restoreRecycleBinItem(restoreTarget.id); setRestoreTarget(null); load(); }}
      />
    </>
  );
}
