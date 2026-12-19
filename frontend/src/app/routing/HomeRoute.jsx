import { HomePage } from "../home/HomePage.jsx";

// V2 Phase 5: one role-aware homepage for everyone. Widgets come from the
// server's registry (permissions, employee link, module state); the
// operational dashboards (Gate Pass, guard desk, Workforce) remain available
// from their widgets and the menu.
export function HomeRoute() {
  return <HomePage />;
}
