import { useId, useState } from "react";
import { Dialog } from "../components/Dialog.jsx";
import { Button } from "../components/Button.jsx";
import { detectPlatform, promptInstall, usePwaState } from "./pwa-state.js";
import { INSTALL_INSTRUCTIONS } from "./install-instructions.js";
import styles from "./InstallButton.module.css";

export function InstallInstructions({ platform }) {
  const guide = INSTALL_INSTRUCTIONS[platform] ?? INSTALL_INSTRUCTIONS.other;
  return (
    <>
      <p className={styles.platform}>{guide.title}</p>
      <ol className={styles.steps}>
        {guide.steps.map((step) => (
          <li key={step}>{step}</li>
        ))}
      </ol>
    </>
  );
}

// variant: "nav" (dark navigation chrome) | "inline" (light surfaces).
// Hidden once installed; never auto-prompts — every prompt is user-initiated.
export function InstallButton({ variant = "inline", className }) {
  const { installed, promptAvailable, installing } = usePwaState();
  const [dialogOpen, setDialogOpen] = useState(false);
  const titleId = useId();

  if (installed) return null;

  async function handleClick() {
    if (promptAvailable) {
      const outcome = await promptInstall();
      if (outcome !== null) return;
    }
    setDialogOpen(true);
  }

  const label = installing ? "Installing…" : "Install D-SET";
  const button =
    variant === "nav" ? (
      <button type="button" className={[styles.navButton, className].filter(Boolean).join(" ")} onClick={handleClick} disabled={installing}>
        <DownloadIcon />
        {label}
      </button>
    ) : (
      <Button variant="secondary" className={className} onClick={handleClick} disabled={installing}>
        {label}
      </Button>
    );

  return (
    <>
      {button}
      {installing && (
        <span className={styles.srOnly} role="status">
          Your browser is installing D-SET.
        </span>
      )}
      <Dialog open={dialogOpen} onClose={() => setDialogOpen(false)} title="Install D-SET" labelledBy={titleId}>
        <p className={styles.intro}>
          Installing adds D-SET to your home screen or app list so it opens in its own window. It's the same secure
          site; you still sign in as usual.
        </p>
        <InstallInstructions platform={detectPlatform()} />
        <div className={styles.actions}>
          <Button onClick={() => setDialogOpen(false)}>Close</Button>
        </div>
      </Dialog>
    </>
  );
}

function DownloadIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 3v12" />
      <path d="m7 10 5 5 5-5" />
      <path d="M5 21h14" />
    </svg>
  );
}
