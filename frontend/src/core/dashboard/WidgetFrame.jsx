import { Component, Suspense } from "react";
import { Link } from "react-router-dom";
import styles from "./Dashboard.module.css";

// One widget's frame: title, optional "view all", read-only note, and an
// error boundary so a failing widget never takes down the dashboard.
class Boundary extends Component {
  constructor(props) {
    super(props);
    this.state = { failed: false };
  }
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    if (this.state.failed) return <p className={styles.error} role="alert">This section couldn't be shown. Other sections are unaffected.</p>;
    return this.props.children;
  }
}

export function WidgetFrame({ widget, children }) {
  return (
    <section className={styles.widget} aria-labelledby={`w-${widget.id}`}>
      <div className={styles.head}>
        <h2 className={styles.title} id={`w-${widget.id}`}>{widget.title}</h2>
        {widget.drillDown && <Link className={styles.more} to={widget.drillDown}>View all</Link>}
      </div>
      {widget.moduleState === "READ_ONLY" && <span className={styles.readOnly}>Read-only at the moment: you can look but not change.</span>}
      <Boundary>
        <Suspense fallback={<div className={styles.skeleton} aria-busy="true" />}>{children}</Suspense>
      </Boundary>
    </section>
  );
}

// Loading / error / content for a widget's own request.
export function WidgetState({ state, children, empty }) {
  if (state.error) return <p className={styles.error} role="alert">{state.error}</p>;
  if (state.data === undefined) return <div className={styles.skeleton} aria-busy="true" />;
  if (empty && empty(state.data)) return <p className={styles.empty}>{typeof empty.message === "string" ? empty.message : "Nothing here right now."}</p>;
  return children(state.data);
}
