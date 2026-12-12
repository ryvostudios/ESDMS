import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { apiClient } from "../../core/api/client.js";
import { Button } from "../../shared/components/Button.jsx";
import { FormField, Input } from "../../shared/components/FormField.jsx";
import styles from "./Security.module.css";

// Public: the account owner sets a new password from the single-use link an
// administrator gave them. The token travels in the URL fragment (never sent
// to servers or logs) and is removed from the address bar immediately.
function readToken() {
  const token = window.location.hash.slice(1);
  if (token) window.history.replaceState(null, "", window.location.pathname);
  return token;
}

export function RecoverPage() {
  const [token] = useState(readToken);
  const [status, setStatus] = useState(token ? null : { valid: false });
  const [form, setForm] = useState({ password: "", confirm: "", code: "" });
  const [error, setError] = useState("");
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!token) return;
    apiClient.post("/security/recovery/status", { token }, { suppressUnauthorizedHandling: true })
      .then((r) => setStatus(r.data)).catch(() => setStatus({ valid: false }));
  }, [token]);

  async function submit(event) {
    event.preventDefault();
    if (form.password !== form.confirm) return setError("The passwords don't match.");
    setBusy(true);
    setError("");
    try {
      await apiClient.post("/security/recovery/complete", { token, newPassword: form.password, ...(form.code.trim() ? { code: form.code.trim() } : {}) }, { suppressUnauthorizedHandling: true });
      setDone(true);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className={styles.public}>
      <section className={styles.card} aria-labelledby="recover-heading">
        <h1 id="recover-heading" className={styles.heading}>Set a new password</h1>
        {done ? (
          <>
            <p className={styles.text}>Your password has been changed and all your sessions were signed out.</p>
            <Link to="/login">Sign in</Link>
          </>
        ) : !status ? (
          <p className={styles.text}>Checking your link…</p>
        ) : !status.valid ? (
          <p className={styles.text}>{status.operatorRequired
            ? "This recovery can't be completed here. Ask your IT administrator to finish it using the documented recovery procedure."
            : "This link is invalid, expired or already used. Ask your IT administrator for a new one."}</p>
        ) : (
          <form onSubmit={submit} className={styles.setup}>
            <FormField label="New password" htmlFor="recover-password" required hint="At least 12 characters.">
              <Input id="recover-password" type="password" autoComplete="new-password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} />
            </FormField>
            <FormField label="Confirm new password" htmlFor="recover-confirm" required>
              <Input id="recover-confirm" type="password" autoComplete="new-password" value={form.confirm} onChange={(e) => setForm({ ...form, confirm: e.target.value })} />
            </FormField>
            {status.mfaRequired && (
              <FormField label="Authenticator or recovery code" htmlFor="recover-code" required hint="Your account uses two-step verification, so only you can finish this.">
                <Input id="recover-code" autoComplete="one-time-code" value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value })} />
              </FormField>
            )}
            {error && <p role="alert" className={styles.error}>{error}</p>}
            <Button type="submit" loading={busy} disabled={form.password.length < 12 || (status.mfaRequired && !form.code.trim())}>Set password</Button>
          </form>
        )}
      </section>
    </main>
  );
}
