import { useCallback, useEffect, useState } from "react";
import { apiClient } from "../../core/api/client.js";
import { useAuth } from "../../core/auth/AuthContext.jsx";
import { Button } from "../../shared/components/Button.jsx";
import { FormField, Input, Select, Textarea } from "../../shared/components/FormField.jsx";
import { ErrorState, LoadingState } from "../../shared/components/StatePanel.jsx";
import { StatusBadge } from "../../shared/components/StatusBadge.jsx";
import styles from "./ItAuthorityPanel.module.css";

const TONE = { PENDING: "warning", APPROVED: "success", REJECTED: "danger", CANCELLED: "neutral" };

// HR requests protected IT Manager authority for an employee; the CEO
// decides. A job title alone never grants it (the server enforces this).
export function ItAuthorityPanel() {
  const { hasPermission } = useAuth();
  const canRequest = hasPermission("it_authority.request");
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let active = true;
    apiClient.get("/it-authority").then((r) => active && setData(r.data)).catch((e) => active && setError(e.message));
    return () => {
      active = false;
    };
  }, [reloadKey]);
  const reload = useCallback(() => setReloadKey((key) => key + 1), []);

  async function act(path, body, success) {
    setMessage("");
    try {
      await apiClient.post(path, body);
      setMessage(success);
      reload();
    } catch (e) {
      setMessage(e.message);
    }
  }

  if (error) return <ErrorState message={error} />;
  if (!data) return <LoadingState message="Loading IT authority…" />;

  return (
    <div className={styles.wrap}>
      <p className={styles.lead}>
        The IT Manager administers ESDMS company-wide: modules, users, roles, branding, integrations and audit. It
        includes no access to employee, payroll or procurement records. A job title never grants it: HR requests it for an
        employee with a login, and only the CEO can approve.
      </p>
      {message && <p className={styles.message} role="status">{message}</p>}

      <section className={styles.card} aria-labelledby="it-current">
        <h2 id="it-current" className={styles.heading}>Current IT Managers</h2>
        {data.managers.length === 0 ? <p className={styles.muted}>Nobody has IT Manager authority.</p> : (
          <ul className={styles.list}>
            {data.managers.map((manager) => (
              <li key={manager.id} className={styles.row}>
                <span>{manager.fullName} · {manager.email} · {manager.siteName}{!manager.isActive && " · inactive"}</span>
                {data.canApprove && <RevokeControl manager={manager} onRevoke={(body) => act("/it-authority/revoke", body, "IT authority revoked.")} />}
              </li>
            ))}
          </ul>
        )}
      </section>

      {canRequest && <RequestForm onSubmit={(body) => act("/it-authority/requests", body, "Request sent to the CEO.")} />}

      <section className={styles.card} aria-labelledby="it-requests">
        <h2 id="it-requests" className={styles.heading}>Requests</h2>
        {data.requests.length === 0 ? <p className={styles.muted}>No requests yet.</p> : (
          <ul className={styles.list}>
            {data.requests.map((request) => (
              <li key={request.id} className={styles.request}>
                <div className={styles.requestHead}>
                  <strong>{request.target_name}</strong>
                  <StatusBadge tone={TONE[request.status]} label={request.status.charAt(0) + request.status.slice(1).toLowerCase()} />
                </div>
                <p className={styles.muted}>
                  {request.employee_code ? `${request.employee_code} · ` : ""}{request.position_name ?? "No position recorded"} · {request.target_site}
                </p>
                <p>Requested by {request.requested_by ?? "—"}: “{request.reason}”</p>
                {request.decided_by && <p className={styles.muted}>Decided by {request.decided_by}{request.decision_reason ? `: “${request.decision_reason}”` : ""}</p>}
                {request.status === "PENDING" && data.canApprove && (
                  <Decision onDecide={(kind, reason) => act(`/it-authority/requests/${request.id}/${kind}`, { reason }, kind === "approve" ? "IT authority granted. Their sessions were signed out." : "Request rejected.")} />
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function RequestForm({ onSubmit }) {
  const [search, setSearch] = useState("");
  const [results, setResults] = useState([]);
  const [employeeId, setEmployeeId] = useState("");
  const [reason, setReason] = useState("");

  useEffect(() => {
    if (search.trim().length < 2) return undefined;
    let active = true;
    const timer = setTimeout(() => {
      apiClient.get(`/employees?search=${encodeURIComponent(search.trim())}&pageSize=20`)
        .then((r) => active && setResults((r.data ?? []).filter((employee) => employee.hasLogin)))
        .catch(() => active && setResults([]));
    }, 250);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [search]);

  return (
    <section className={styles.card} aria-labelledby="it-request">
      <h2 id="it-request" className={styles.heading}>Request IT Manager authority</h2>
      <FormField label="Find employee (with a login)" htmlFor="it-search">
        <Input id="it-search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Name or employee ID" />
      </FormField>
      <FormField label="Employee" htmlFor="it-employee">
        <Select id="it-employee" value={employeeId} onChange={(e) => setEmployeeId(e.target.value)}>
          <option value="">Choose…</option>
          {results.map((employee) => (
            <option key={employee.id} value={employee.id}>
              {employee.fullLegalName} · {employee.employeeCode}{employee.positionName ? ` · ${employee.positionName}` : ""}
            </option>
          ))}
        </Select>
      </FormField>
      <FormField label="Reason" htmlFor="it-reason" required>
        <Textarea id="it-reason" value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} />
      </FormField>
      <Button disabled={!employeeId || reason.trim().length < 3} onClick={() => onSubmit({ employeeId, reason })}>Send to CEO</Button>
    </section>
  );
}

function Decision({ onDecide }) {
  const [reason, setReason] = useState("");
  return (
    <div className={styles.decision}>
      <FormField label="Decision note (optional)" htmlFor="it-decision">
        <Input id="it-decision" value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} />
      </FormField>
      <div className={styles.actions}>
        <Button onClick={() => onDecide("approve", reason)}>Approve</Button>
        <Button variant="secondary" onClick={() => onDecide("reject", reason)}>Reject</Button>
      </div>
    </div>
  );
}

function RevokeControl({ manager, onRevoke }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  if (!open) return <Button variant="secondary" onClick={() => setOpen(true)}>Revoke…</Button>;
  return (
    <div className={styles.decision}>
      <FormField label={`Reason for revoking ${manager.fullName}`} htmlFor={`revoke-${manager.id}`} required>
        <Input id={`revoke-${manager.id}`} value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} />
      </FormField>
      <div className={styles.actions}>
        <Button variant="danger" disabled={reason.trim().length < 3} onClick={() => onRevoke({ userId: manager.id, nextRole: "EMPLOYEE", reason })}>Revoke (becomes Employee)</Button>
        <Button variant="secondary" onClick={() => setOpen(false)}>Cancel</Button>
      </div>
    </div>
  );
}
