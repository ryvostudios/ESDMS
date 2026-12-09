import { PageHeader } from "../../shared/components/PageHeader.jsx";
import { InstallButton, InstallInstructions } from "../../shared/pwa/InstallButton.jsx";
import { detectPlatform, usePwaState } from "../../shared/pwa/pwa-state.js";
import { usePublicContent } from "../../modules/cms/public-content.js";
import styles from "./HelpPage.module.css";

export function HelpPage() {
  const { installed, installing } = usePwaState();
  const content = usePublicContent();

  return (
    <>
      <PageHeader title="Help" description="Install ESDMS on this device and find support." />
      <section className={styles.card} aria-labelledby="help-install">
        <h2 id="help-install" className={styles.heading}>Install ESDMS</h2>
        {installed ? (
          <p className={styles.text}>ESDMS is running as an installed app on this device.</p>
        ) : (
          <>
            <p className={styles.text}>
              {installing
                ? "Your browser is installing ESDMS. It will appear in your apps when the browser finishes."
                : "Install ESDMS to open it from your home screen, Dock or Start menu in its own window."}
            </p>
            <InstallButton />
            <InstallInstructions platform={detectPlatform()} />
          </>
        )}
      </section>
      <section className={styles.card} aria-labelledby="help-support">
        <h2 id="help-support" className={styles.heading}>Support</h2>
        <p className={styles.text}>
          {content["support.help"] || "Contact your site administrator or the IT department for help with your account."}
        </p>
      </section>
    </>
  );
}
