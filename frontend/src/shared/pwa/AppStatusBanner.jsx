import { reloadForUpdate, usePwaState } from "./pwa-state.js";
import styles from "./AppStatusBanner.module.css";

// Connection and update notices. Offline never implies saved/queued work:
// ESDMS has no offline data mode, so the text says exactly that.
export function AppStatusBanner() {
  const { online, updateReady } = usePwaState();

  return (
    <>
      {!online && (
        <div className={`${styles.banner} ${styles.offline}`} role="status">
          You're offline. ESDMS can't load or save anything until your connection returns.
        </div>
      )}
      {updateReady && (
        <div className={`${styles.banner} ${styles.update}`} role="status">
          <span>A new version of ESDMS is available.</span>
          <button type="button" className={styles.action} onClick={reloadForUpdate}>
            Reload to update
          </button>
        </div>
      )}
    </>
  );
}
