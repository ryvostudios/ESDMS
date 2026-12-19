import { Fragment, useContext } from "react";
import { NavLink } from "react-router-dom";
import { useAuth } from "../../core/auth/AuthContext.jsx";
import { applyNavigationSettings } from "./navigation.js";
import { NavigationContext } from "./NavigationContext.js";
import { useModuleStates } from "../../core/modules/ModuleStatesContext.jsx";
import { UNAVAILABLE_STATES } from "../../core/modules/module-paths.js";
import styles from "./Sidebar.module.css";

export function NavList({ onNavigate, preview }) {
  const { user, hasPermission } = useAuth();
  const { moduleAt } = useModuleStates();
  const { entries } = useContext(NavigationContext);
  const items = applyNavigationSettings(preview ?? entries).filter(({ to, permission, allPermissions, requiresEmployee, hidden }) =>
    !hidden &&
    (!permission || hasPermission(...permission)) &&
    (!allPermissions || allPermissions.every((code) => hasPermission(code))) &&
    (!requiresEmployee || Boolean(user?.employeeId)) &&
    !UNAVAILABLE_STATES.has(moduleAt(to)?.state));

  return (
    <nav className={styles.nav} aria-label={preview ? "Navigation preview" : "Primary"}>
      {items.map(({ label, to, icon: Icon, end, group }, index) => (
          <Fragment key={to}>
          {group && group !== items[index - 1]?.group && <h3 className={styles.navGroup}>{group}</h3>}
          {preview ? <span className={styles.navLink}><Icon />{label}</span> : (
          <NavLink
            to={to}
            end={end}
            onClick={onNavigate}
            className={({ isActive }) => [styles.navLink, isActive ? styles.navLinkActive : ""].join(" ")}
          >
            <Icon />
            {label}
            {moduleAt(to)?.state === "READ_ONLY" && <span className={styles.navBadge}>Read-only</span>}
          </NavLink>
          )}
          </Fragment>
      ))}
    </nav>
  );
}
