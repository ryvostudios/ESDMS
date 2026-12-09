import { useEffect, useState } from "react";
import { apiClient } from "../../core/api/client.js";
import { PageHeader } from "../../shared/components/PageHeader.jsx";
import { Button } from "../../shared/components/Button.jsx";
import { FormField, Input } from "../../shared/components/FormField.jsx";
import { ErrorState, LoadingState } from "../../shared/components/StatePanel.jsx";
import { StatusBadge } from "../../shared/components/StatusBadge.jsx";
import styles from "./Security.module.css";

// The user's own two-step verification. Optional until a company rollout is
// approved; required to start recoveries for other accounts.
export function SecuritySettingsPage() {
  const [status, setStatus] = useState(null);
  const [error, setError] = useState("");
  const [setup, setSetup] = useState(null);
  const [code, setCode] = useState("");
  const [codes, setCodes] = useState(null);
  const [disable, setDisable] = useState({ open: false, password: "", code: "" });
  const [message, setMessage] = useState("");
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let active = true;
    apiClient.get("/security/mfa").then((r) => active && setStatus(r.data)).catch((e) => active && setError(e.message));
    return () => {
      active = false;
    };
  }, [reloadKey]);
  const reload = () => setReloadKey((key) => key + 1);

  async function run(fn) {
    setMessage("");
    try {
      await fn();
    } catch (e) {
      setMessage(e.message);
    }
  }

  if (error) return <ErrorState message={error} />;
  if (!status) return <LoadingState message="Loading security settings…" />;

  return (
    <>
      <PageHeader title="Security" description="Protect your account with two-step verification." />
      {message && <p className={styles.message} role="status">{message}</p>}
      <section className={styles.card} aria-labelledby="mfa-heading">
        <div className={styles.titleLine}>
          <h2 id="mfa-heading" className={styles.heading}>Two-step verification</h2>
          <StatusBadge tone={status.enabled ? "success" : "neutral"} label={status.enabled ? "On" : "Off"} />
        </div>
        <p className={styles.text}>
          After your password, you'll also enter a 6-digit code from an authenticator app (Google Authenticator, Microsoft
          Authenticator, 1Password and similar). It's required for starting password recoveries and other high-risk administration.
        </p>
        {!status.configured && <p className={styles.text}>Two-step verification isn't configured on this server yet. Ask your IT administrator.</p>}

        {codes && (
          <div className={styles.codes}>
            <p><strong>Save these recovery codes now.</strong> Each works once if you lose your phone. They won't be shown again.</p>
            <ul>{codes.map((c) => <li key={c}><code>{c}</code></li>)}</ul>
            <Button variant="secondary" onClick={() => setCodes(null)}>I've saved them</Button>
          </div>
        )}

        {!status.enabled && status.configured && !setup && (
          <Button onClick={() => run(async () => setSetup((await apiClient.post("/security/mfa/enroll")).data))}>Turn on two-step verification</Button>
        )}
        {setup && (
          <div className={styles.setup}>
            <ol className={styles.steps}>
              <li>Open your authenticator app and scan this code, or enter the key manually.</li>
              <li>Enter the 6-digit code the app shows.</li>
            </ol>
            <img src={setup.qrDataUrl} alt="QR code for your authenticator app" width="220" height="220" />
            <p className={styles.text}>Key: <code className={styles.secret}>{setup.secret}</code></p>
            <FormField label="6-digit code" htmlFor="mfa-confirm">
              <Input id="mfa-confirm" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => setCode(e.target.value)} />
            </FormField>
            <Button disabled={!/^\d{6}$/.test(code)} onClick={() => run(async () => {
              const r = await apiClient.post("/security/mfa/confirm", { code });
              setCodes(r.data.recoveryCodes);
              setSetup(null);
              setCode("");
              reload();
            })}>Confirm</Button>
          </div>
        )}

        {status.enabled && (
          <>
            <p className={styles.text}>{status.recoveryCodesRemaining} recovery code(s) left.</p>
            {!disable.open ? (
              <Button variant="secondary" onClick={() => setDisable({ open: true, password: "", code: "" })}>Turn off…</Button>
            ) : (
              <div className={styles.setup}>
                <FormField label="Password" htmlFor="mfa-off-password" required>
                  <Input id="mfa-off-password" type="password" autoComplete="current-password" value={disable.password} onChange={(e) => setDisable({ ...disable, password: e.target.value })} />
                </FormField>
                <FormField label="Authenticator or recovery code" htmlFor="mfa-off-code" required>
                  <Input id="mfa-off-code" autoComplete="one-time-code" value={disable.code} onChange={(e) => setDisable({ ...disable, code: e.target.value })} />
                </FormField>
                <div className={styles.actions}>
                  <Button variant="danger" disabled={!disable.password || !disable.code} onClick={() => run(async () => {
                    await apiClient.post("/security/mfa/disable", { password: disable.password, code: disable.code.trim() });
                    setDisable({ open: false, password: "", code: "" });
                    reload();
                  })}>Turn off two-step verification</Button>
                  <Button variant="secondary" onClick={() => setDisable({ open: false, password: "", code: "" })}>Cancel</Button>
                </div>
              </div>
            )}
          </>
        )}
      </section>
    </>
  );
}
