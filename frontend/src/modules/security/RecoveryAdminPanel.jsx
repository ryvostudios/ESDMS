import { useEffect, useState } from "react";
import { apiClient } from "../../core/api/client.js";
import { useAuth } from "../../core/auth/AuthContext.jsx";
import { Button } from "../../shared/components/Button.jsx";
import { FormField, Select, Textarea } from "../../shared/components/FormField.jsx";
import { ErrorState, LoadingState } from "../../shared/components/StatePanel.jsx";
import { formatEnumLabel } from "../../shared/utilities/format.js";
import styles from "./Security.module.css";

// Start a password recovery or reset a lost authenticator for another
// account. The server requires your own two-step verification and a reason,
// audits everything and notifies the owner and every CEO/IT account.
export function RecoveryAdminPanel() {
  const { hasPermission, user } = useAuth();
  const [users, setUsers] = useState(null);
  const [error, setError] = useState("");
  const [targetId, setTargetId] = useState("");
  const [reason, setReason] = useState("");
  const [result, setResult] = useState(null);
  const [message, setMessage] = useState("");

  useEffect(() => {
    let active = true;
    apiClient.get("/users").then((r) => active && setUsers(r.data)).catch((e) => active && setError(e.message));
    return () => {
      active = false;
    };
  }, []);

  if (error) return <ErrorState message={error} />;
  if (!users) return <LoadingState message="Loading accounts…" />;
  const others = users.filter((u) => u.id !== user.id && u.is_active !== false);

  async function run(fn) {
    setMessage("");
    setResult(null);
    try {
      await fn();
    } catch (e) {
      setMessage(e.message);
    }
  }

  return (
    <div>
      <p className={styles.text}>
        You never see or set anyone's password. A recovery creates a single-use link (valid 60 minutes) that the account
        owner opens to choose their own password; all their sessions end immediately. For accounts with two-step verification
        the owner must also enter their own code, so the link alone can't be used by someone else. CEO and IT Manager accounts
        can be recovered here only when they use two-step verification. Until email delivery is configured, give the link to the
        owner in person or through a channel you trust.
      </p>
      {message && <p className={styles.message} role="alert">{message}</p>}
      <section className={styles.card} aria-labelledby="recovery-heading">
        <h2 id="recovery-heading" className={styles.heading}>Account</h2>
        <FormField label="Account" htmlFor="recovery-user" required>
          <Select id="recovery-user" value={targetId} onChange={(e) => setTargetId(e.target.value)}>
            <option value="">Choose an account…</option>
            {others.map((u) => <option key={u.id} value={u.id}>{u.full_name ?? u.fullName} · {formatEnumLabel(u.role)} · {u.email}</option>)}
          </Select>
        </FormField>
        <FormField label="Reason (recorded in the audit log and shown to the owner)" htmlFor="recovery-reason" required>
          <Textarea id="recovery-reason" value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} />
        </FormField>
        <div className={styles.actions}>
          {hasPermission("security.recovery.initiate") && (
            <Button disabled={!targetId || reason.trim().length < 3} onClick={() => run(async () => {
              const r = await apiClient.post("/security/recovery", { userId: targetId, reason });
              setResult(r.data);
            })}>Start password recovery</Button>
          )}
          {hasPermission("security.mfa.manage") && (
            <Button variant="secondary" disabled={!targetId || reason.trim().length < 3} onClick={() => run(async () => {
              await apiClient.post(`/security/mfa/${targetId}/reset`, { reason });
              setMessage("Two-step verification was reset. The owner's sessions were signed out; they can set it up again.");
            })}>Reset two-step verification</Button>
          )}
        </div>
        {result && (
          <div className={styles.codes} role="status">
            <p><strong>Recovery link for {result.targetName}</strong>. Valid until {new Date(result.expiresAt).toLocaleString()}. Shown once.</p>
            <p><code className={styles.secret}>{result.recoveryUrl}</code></p>
            <Button variant="secondary" onClick={() => navigator.clipboard?.writeText(result.recoveryUrl)}>Copy link</Button>
            {result.ownerProofRequired && <p>The owner will also need their own authenticator or recovery code.</p>}
          </div>
        )}
      </section>
    </div>
  );
}
