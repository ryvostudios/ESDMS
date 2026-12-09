import { useLocation } from "react-router-dom";
import { useModuleStates } from "../../core/modules/ModuleStatesContext.jsx";
import { UNAVAILABLE_STATES } from "../../core/modules/module-paths.js";
import styles from "./ModuleUnavailable.module.css";

const COPY = {
  DISABLED: "is turned off. Its records are kept and will be available again when it is re-enabled. Contact your IT administrator if you need it.",
  MAINTENANCE: "is under maintenance. Please try again later.",
  NOT_IMPLEMENTED: "is not available yet.",
};

// Wraps the routed page: an unavailable module shows an explanation instead
// of a page whose every request would be refused by the server anyway.
export function ModuleGuard({ children }) {
  const { pathname } = useLocation();
  const { moduleAt } = useModuleStates();
  const module = moduleAt(pathname);

  if (module && UNAVAILABLE_STATES.has(module.state)) {
    return (
      <section className={styles.panel} role="status">
        <h1 className={styles.title}>{module.name} is unavailable</h1>
        <p className={styles.text}>{module.name} {COPY[module.state]}</p>
      </section>
    );
  }
  return (
    <>
      {module?.state === "READ_ONLY" && (
        <p className={styles.notice} role="status">
          {module.name} is read-only right now. You can view records but not change them.
        </p>
      )}
      {children}
    </>
  );
}
