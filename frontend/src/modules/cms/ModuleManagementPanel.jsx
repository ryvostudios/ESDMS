import { useCallback, useEffect, useId, useMemo, useState } from "react";
import { apiClient } from "../../core/api/client.js";
import { useAuth } from "../../core/auth/AuthContext.jsx";
import { Button } from "../../shared/components/Button.jsx";
import { Dialog } from "../../shared/components/Dialog.jsx";
import { FormField, Select, Textarea } from "../../shared/components/FormField.jsx";
import { ErrorState, LoadingState } from "../../shared/components/StatePanel.jsx";
import { StatusBadge } from "../../shared/components/StatusBadge.jsx";
import styles from "./ModuleManagementPanel.module.css";

const STATE_LABEL = {
  ENABLED: "Enabled", READ_ONLY: "Read-only", MAINTENANCE: "Maintenance", DISABLED: "Disabled", NOT_IMPLEMENTED: "Not implemented",
};
const STATE_TONE = { ENABLED: "success", READ_ONLY: "info", MAINTENANCE: "warning", DISABLED: "danger", NOT_IMPLEMENTED: "neutral" };
const STATES = ["ENABLED", "READ_ONLY", "MAINTENANCE", "DISABLED"];

// Module Management: draft one or more state changes, review the server's
// impact analysis, then confirm with a reason. The server re-validates
// everything; this screen only explains.
export function ModuleManagementPanel() {
  const { hasPermission, user } = useAuth();
  const canManage = hasPermission("modules.manage");
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [draft, setDraft] = useState({});
  const [review, setReview] = useState(null);
  const [message, setMessage] = useState("");

  const load = useCallback(
    () => apiClient.get("/cms/modules").then((response) => setData(response.data)).catch((e) => setError(e.message)),
    [],
  );
  useEffect(() => {
    let active = true;
    apiClient.get("/cms/modules").then((response) => active && setData(response.data)).catch((e) => active && setError(e.message));
    return () => {
      active = false;
    };
  }, []);

  const scopeSiteId = data?.companyWideAuthority ? null : (data?.scopeSiteId ?? user?.siteId ?? null);
  const changes = useMemo(
    () => Object.entries(draft).map(([moduleId, state]) => ({ moduleId, siteId: scopeSiteId, state })),
    [draft, scopeSiteId],
  );

  if (error) return <ErrorState message={error} />;
  if (!data) return <LoadingState message="Loading modules…" />;

  const groups = Object.groupBy ? Object.groupBy(data.modules, (m) => m.category) : groupBy(data.modules);
  const currentState = (module) =>
    scopeSiteId ? (module.siteStates.find((s) => s.siteId === scopeSiteId)?.state ?? module.companyState) : module.companyState;

  async function openReview() {
    setMessage("");
    try {
      const response = await apiClient.post("/cms/modules/plan", { changes });
      setReview(response.data);
    } catch (e) {
      setMessage(e.message);
    }
  }

  return (
    <section className={styles.wrap} aria-labelledby="modules-heading">
      <h2 id="modules-heading" className={styles.heading}>Modules</h2>
      <p className={styles.lead}>
        {data.companyWideAuthority
          ? "Changes here apply to every site unless a site has its own setting."
          : "You can change modules for your own site only."}{" "}
        Turning a module off never deletes its records, documents or configuration. Platform components can't be turned off.
      </p>
      {message && <p className={styles.error} role="alert">{message}</p>}

      {Object.entries(groups).map(([category, modules]) => (
        <div key={category} className={styles.group}>
          <h3 className={styles.category}>{category}</h3>
          <ul className={styles.list}>
            {modules.map((module) => (
              <li key={module.id} className={styles.row}>
                <div className={styles.main}>
                  <div className={styles.titleLine}>
                    <span className={styles.name}>{module.name}</span>
                    <StatusBadge tone={STATE_TONE[currentState(module)]} label={STATE_LABEL[currentState(module)]} />
                    {module.core && <span className={styles.tag}>Platform</span>}
                  </div>
                  <p className={styles.description}>{module.description}</p>
                  <p className={styles.meta}>
                    {module.dependsOn.length > 0 && <>Needs: {module.dependsOn.map((id) => nameOf(data, id)).join(", ")}. </>}
                    {module.dependents.length > 0 && <>Used by: {module.dependents.map((id) => nameOf(data, id)).join(", ")}. </>}
                    {module.outstandingWork?.count > 0 && <>In progress: {module.outstandingWork.count} {module.outstandingWork.label}. </>}
                    {module.siteStates.length > 0 && data.companyWideAuthority && (
                      <>Site settings: {module.siteStates.map((s) => `${s.siteName}: ${STATE_LABEL[s.state]}`).join(", ")}.</>
                    )}
                  </p>
                </div>
                {canManage && module.manageable && (
                  <div className={styles.control}>
                    <FormField label={`New state for ${module.name}`} htmlFor={`state-${module.id}`}>
                      <Select
                        id={`state-${module.id}`}
                        value={draft[module.id] ?? currentState(module)}
                        onChange={(event) => {
                          const value = event.target.value;
                          setDraft((previous) => {
                            const next = { ...previous };
                            if (value === currentState(module)) delete next[module.id];
                            else next[module.id] = value;
                            return next;
                          });
                        }}
                      >
                        {STATES.map((state) => <option key={state} value={state}>{STATE_LABEL[state]}</option>)}
                      </Select>
                    </FormField>
                  </div>
                )}
              </li>
            ))}
          </ul>
        </div>
      ))}

      {canManage && (
        <div className={styles.actions}>
          <span className={styles.meta}>{changes.length ? `${changes.length} pending change${changes.length > 1 ? "s" : ""}` : "No pending changes"}</span>
          <Button variant="secondary" disabled={!changes.length} onClick={() => setDraft({})}>Discard</Button>
          <Button disabled={!changes.length} onClick={openReview}>Review impact</Button>
        </div>
      )}

      <h3 className={styles.category}>Recent changes</h3>
      {data.history.length === 0 ? (
        <p className={styles.meta}>No module changes have been made.</p>
      ) : (
        <ul className={styles.history}>
          {data.history.map((entry, index) => (
            <li key={index}>
              <strong>{nameOf(data, entry.metadata.moduleId)}</strong>: {STATE_LABEL[entry.metadata.from]} → {STATE_LABEL[entry.metadata.to]}
              {entry.metadata.siteId ? " (one site)" : " (company-wide)"} by {entry.actor}, {new Date(entry.created_at).toLocaleString()} — “{entry.metadata.reason}”
            </li>
          ))}
        </ul>
      )}

      {review && (
        <ReviewDialog
          data={data}
          review={review}
          changes={changes}
          onClose={() => setReview(null)}
          onApplied={async () => {
            setReview(null);
            setDraft({});
            setMessage("Module changes applied.");
            await load();
          }}
        />
      )}
    </section>
  );
}

function ReviewDialog({ data, review, changes, onClose, onApplied }) {
  const titleId = useId();
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  async function confirm() {
    setSaving(true);
    setError("");
    try {
      await apiClient.put("/cms/modules/states", { changes, reason, confirmed: true });
      await onApplied();
    } catch (e) {
      setError(e.details?.problems?.map((p) => p.message).join(" ") || e.message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open onClose={onClose} title="Review module changes" labelledBy={titleId}>
      <ul className={styles.impacts}>
        {review.impacts.map((impact) => (
          <li key={impact.moduleId}>
            <strong>{nameOf(data, impact.moduleId)}</strong>: {STATE_LABEL[impact.before]} → {STATE_LABEL[impact.after]}. {impact.reads}
            {impact.outstandingWork && <> {impact.outstandingWork.count} {impact.outstandingWork.label}.</>}
            {impact.pausedJobs > 0 && <> {impact.pausedJobs} queued background job(s) will wait until it is available again.</>}
          </li>
        ))}
      </ul>
      {review.problems.length > 0 ? (
        <div className={styles.error} role="alert">
          <p>This change can't be applied:</p>
          <ul>{review.problems.map((problem, index) => <li key={index}>{problem.message}</li>)}</ul>
          <p>Add the related modules to the same change, or choose a less restrictive state.</p>
        </div>
      ) : (
        <FormField label="Reason (recorded in the audit log)" htmlFor="module-change-reason" required>
          <Textarea id="module-change-reason" value={reason} onChange={(event) => setReason(event.target.value)} maxLength={500} />
        </FormField>
      )}
      {error && <p className={styles.error} role="alert">{error}</p>}
      <div className={styles.dialogActions}>
        <Button variant="secondary" onClick={onClose}>Cancel</Button>
        {review.problems.length === 0 && (
          <Button variant="danger" loading={saving} disabled={reason.trim().length < 3} onClick={confirm}>Apply changes</Button>
        )}
      </div>
    </Dialog>
  );
}

function nameOf(data, id) {
  return data.modules.find((module) => module.id === id)?.name ?? id;
}

function groupBy(modules) {
  return modules.reduce((groups, module) => {
    (groups[module.category] ??= []).push(module);
    return groups;
  }, {});
}
