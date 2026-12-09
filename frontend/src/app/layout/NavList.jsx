import { NavLink } from "react-router-dom";
import { useAuth } from "../../core/auth/AuthContext.jsx";
import { NAV_ITEMS } from "./navigation.js";
import { useModuleStates } from "../../core/modules/ModuleStatesContext.jsx";
import { UNAVAILABLE_STATES } from "../../core/modules/module-paths.js";
import styles from "./Sidebar.module.css";

export function NavList({ onNavigate }) {
  const { user, hasPermission } = useAuth();
  const { moduleAt } = useModuleStates();

  return (
    <nav className={styles.nav} aria-label="Primary">
      {NAV_ITEMS.filter(({ to, permission, allPermissions, requiresEmployee }) =>
        (!permission || hasPermission(...permission)) &&
        (!allPermissions || allPermissions.every((code) => hasPermission(code))) &&
        (!requiresEmployee || Boolean(user?.employeeId)) &&
        !UNAVAILABLE_STATES.has(moduleAt(to)?.state))
        .map(
        ({ label, to, icon: Icon, end }) => (
          <NavLink
            key={to}
            to={to}
            end={end}
            onClick={onNavigate}
            className={({ isActive }) => [styles.navLink, isActive ? styles.navLinkActive : ""].join(" ")}
          >
            <Icon />
            {label}
            {moduleAt(to)?.state === "READ_ONLY" && <span className={styles.navBadge}>Read-only</span>}
          </NavLink>
        ),
      )}
    </nav>
  );
}
