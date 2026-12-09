import { Link } from "react-router-dom";
import styles from "./Dashboard.module.css";

// Shortcuts into an existing module (its own dashboards stay where they are).
export function LinksWidget({ widget }) {
  if (!widget.links?.length) return <p className={styles.meta}>Open from the menu.</p>;
  return <div className={styles.links}>{widget.links.map((l) => <Link key={l.to} className={styles.link} to={l.to}>{l.label}</Link>)}</div>;
}
