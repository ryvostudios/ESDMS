import { CMS_PERMISSIONS } from "../../modules/cms/cms-access.js";
import { HomeIcon, TruckIcon, ClipboardCheckIcon, ScanIcon, BoxIcon } from "../../shared/icons.jsx";

const OFFICE_PERMISSIONS = ["gate_pass.view_own", "gate_pass.view_site"];
// Mirrors modules/attendance/components/AttendanceTabs.jsx (kept local so the
// navigation config doesn't import a page module).
const ATTENDANCE_VIEW = ["attendance.view_department", "attendance.view_site", "attendance.view_all", "attendance.mark", "attendance.finalize", "attendance.correct", "attendance.corrections.review", "attendance.export", "attendance.audit.view", "attendance.policy.manage", "attendance.eligibility.manage"];
const GUARD_PERMISSIONS = ["gate_pass.verify", "gate_pass.exit", "gate_pass.return"];

// `permission` (optional) is a list of permission codes — the item shows if
// the user holds ANY of them. Home (V2 Phase 5) is the role-aware homepage
// for everyone; the Gate Pass office dashboard keeps its own entry.
export const NAV_ITEMS = [
  { label: "Home", to: "/", icon: HomeIcon, end: true },
  { label: "Action Center", to: "/actions", icon: ClipboardCheckIcon },
  { label: "Announcements", to: "/announcements", icon: HomeIcon },
  { label: "Reports & Exports", to: "/reports", icon: ClipboardCheckIcon },
  { label: "Gate Pass Dashboard", to: "/gate-pass-dashboard", icon: TruckIcon, permission: OFFICE_PERMISSIONS },
  { label: "Gate Passes", to: "/gate-passes", icon: TruckIcon, permission: OFFICE_PERMISSIONS },
  { label: "Gate Approvals", to: "/approvals", icon: ClipboardCheckIcon, permission: ["gate_pass.approve"] },
  { label: "Gate", to: "/guard", icon: ScanIcon, end: true, permission: GUARD_PERMISSIONS },
  // ESDMS-018: no `permission` gate here — My Workforce bundles several
  // independently-gated self-service capabilities (documents/rotation/
  // contracts/compensation need no permission at all beyond having a
  // linked Employee record; only its Profile/Leave children additionally
  // check profile.self.view/leave.self.*, inside MyWorkforcePage itself).
  { label: "My Workforce", to: "/workforce/me", icon: HomeIcon, requiresEmployee: true },
  { label: "My Attendance", to: "/attendance/me", icon: ClipboardCheckIcon, permission: ["attendance.self.view"], requiresEmployee: true },
  { label: "Workforce", to: "/workforce", icon: HomeIcon, end: true, permission: ["employees.view"] },
  { label: "Attendance", to: "/attendance", icon: ClipboardCheckIcon, end: true, permission: ATTENDANCE_VIEW },
  { label: "Employees", to: "/workforce/employees", icon: ClipboardCheckIcon, permission: ["employees.view"] },
  { label: "Workforce Overview", to: "/workforce/overview", icon: ClipboardCheckIcon, permission: ["workforce_insights.overview"] },
  { label: "Workforce Calendar", to: "/workforce/calendar", icon: ClipboardCheckIcon, permission: ["workforce_insights.calendar"] },
  { label: "Workforce Setup", to: "/workforce/setup", icon: ClipboardCheckIcon, permission: ["workforce_insights.setup"] },
  { label: "Leave Review", to: "/workforce/leave-review", icon: ClipboardCheckIcon, permission: ["leave.review", "leave.review_department", "leave.approve", "leave.review_transferred"] },
  { label: "Leave Settings", to: "/workforce/leave-admin", icon: ClipboardCheckIcon, permission: ["leave.manage", "leave.allocate", "leave.opening_balance.manage", "leave.adjust", "leave.export"] },
  { label: "Rotation", to: "/workforce/rotation", icon: ClipboardCheckIcon, permission: ["rotation.manage", "rotation.view", "rotation.assign", "rotation.opening_balance.manage", "rotation.adjust", "rotation.export"] },
  { label: "Workforce Ops", to: "/workforce/operations", icon: ClipboardCheckIcon, permission: ["leave.approve", "employee_documents.view", "rotation.adjust"] },
  { label: "Reports", to: "/workforce/reports", icon: ClipboardCheckIcon, allPermissions: ["workforce.reports.view", "workforce.export"] },
  { label: "System Administration", to: "/cms", icon: ClipboardCheckIcon, permission: CMS_PERMISSIONS },
  { label: "Security", to: "/security", icon: HomeIcon },
  { label: "Help", to: "/help", icon: HomeIcon },
  {
    label: "Material Catalog",
    to: "/material-catalog",
    icon: BoxIcon,
    permission: ["material_catalog.view", "material_catalog.manage"],
  },
  {
    label: "Demands",
    to: "/demands",
    icon: ClipboardCheckIcon,
    permission: ["demand.view", "demand.create"],
  },
  {
    label: "Procurement",
    to: "/procurement/pricing",
    icon: BoxIcon,
    permission: ["procurement.pricing"],
  },
  {
    // Operational IPO visibility. Deliberately NOT gated on a price
    // capability: a department lead may follow their own IPO's progress
    // without ever seeing an amount (the backend redacts every commercial
    // column for them, and refuses the IPO PDF outright).
    label: "IPOs",
    to: "/ipos",
    icon: BoxIcon,
    end: true,
    permission: ["ipo.view", "procurement.purchase", "procurement.view_prices"],
  },
  {
    // The delivery document itself. Deliberately separate from Gate Pass:
    // one is the commercial record, the other is vehicle movement.
    label: "Delivery Challans",
    to: "/delivery-challans",
    icon: ClipboardCheckIcon,
    end: true,
    permission: ["dc.view", "dc.manage"],
  },
  {
    label: "Receiving",
    to: "/receiving",
    icon: ClipboardCheckIcon,
    end: true,
    permission: ["receiving.view"],
  },
  {
    label: "Procurement History",
    to: "/procurement/history",
    icon: ClipboardCheckIcon,
    permission: ["ipo.view", "procurement.view_prices", "procurement.purchase", "procurement.export"],
  },
  {
    label: "Drivers",
    to: "/fleet/drivers",
    icon: TruckIcon,
    permission: ["driver.view", "driver.manage"],
  },
  {
    label: "Vehicles",
    to: "/fleet/vehicles",
    icon: TruckIcon,
    permission: ["vehicle.view", "vehicle.manage"],
  },
];

const PROTECTED_PATHS = new Set(["/", "/cms", "/security", "/help"]);

export function applyNavigationSettings(entries) {
  const optional = new Map(NAV_ITEMS.filter(({ to }) => !PROTECTED_PATHS.has(to)).map((item) => [item.to, item]));
  const ordered = [];
  for (const entry of entries) {
    const item = optional.get(entry.path);
    if (!item) continue;
    optional.delete(entry.path);
    ordered.push({ ...item, label: entry.label || item.label, group: entry.group, hidden: entry.hidden });
  }
  ordered.push(...optional.values());
  let index = 0;
  return NAV_ITEMS.map((item) => PROTECTED_PATHS.has(item.to) ? item : ordered[index++]);
}
