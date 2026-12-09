import { useCallback, useEffect, useId, useRef, useState } from "react";
import { apiClient, configureStepUp } from "../../core/api/client.js";
import { Button } from "../../shared/components/Button.jsx";
import { Dialog } from "../../shared/components/Dialog.jsx";
import { FormField, Input } from "../../shared/components/FormField.jsx";

// Answers the API client's STEP_UP_REQUIRED: asks for the password (and the
// authenticator code for two-step accounts), then lets the original request
// retry once. Cancelling surfaces the original refusal to the caller.
export function StepUpProvider({ children }) {
  const [pending, setPending] = useState(null);
  const resolver = useRef(null);
  const titleId = useId();
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    configureStepUp((details) => new Promise((resolve) => {
      resolver.current = resolve;
      setPassword("");
      setCode("");
      setError("");
      setPending(details ?? {});
    }));
    return () => configureStepUp(null);
  }, []);

  // Stable identity: Dialog re-runs its focus management whenever onClose
  // changes, which would steal focus from the field being typed into.
  const finish = useCallback((ok) => {
    resolver.current?.(ok);
    resolver.current = null;
    setPending(null);
  }, []);
  const cancel = useCallback(() => finish(false), [finish]);

  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await apiClient.post("/security/step-up", code.trim() ? { password, code: code.trim() } : { password }, { noStepUpRetry: true });
      finish(true);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      {children}
      <Dialog open={Boolean(pending)} onClose={cancel} title="Confirm it's you" labelledBy={titleId}>
        <form onSubmit={submit} style={{ display: "flex", flexDirection: "column", gap: "var(--space-3)" }}>
          <p style={{ margin: 0 }}>
            This is a sensitive administrative action. Re-enter your password{pending?.requireMfa ? " and your authenticator code" : " (and your authenticator code, if you use two-step verification)"}. You won't be asked again for 10 minutes.
          </p>
          <FormField label="Password" htmlFor="step-up-password" required>
            <Input id="step-up-password" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
          </FormField>
          <FormField label="Authenticator code" htmlFor="step-up-code" hint="6-digit code or a recovery code.">
            <Input id="step-up-code" autoComplete="one-time-code" value={code} onChange={(e) => setCode(e.target.value)} />
          </FormField>
          {error && <p role="alert" style={{ margin: 0, color: "var(--color-danger)" }}>{error}</p>}
          <div style={{ display: "flex", justifyContent: "flex-end", gap: "var(--space-3)" }}>
            <Button variant="secondary" onClick={cancel}>Cancel</Button>
            <Button type="submit" loading={busy} disabled={!password}>Confirm</Button>
          </div>
        </form>
      </Dialog>
    </>
  );
}
