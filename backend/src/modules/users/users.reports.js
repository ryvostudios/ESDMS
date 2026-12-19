import pool from "../../config/database.js";
import { hasCompanyWideAdministration } from "../../shared/authorization/platform-authority.js";
import { assertRowLimit } from "../../shared/reports/filters.js";
import { branding, FILLS, tableReport } from "../../shared/reports/workbook.js";
import { listUserProfiles } from "../../shared/users/user-profile.repository.js";

// Access governance reports (users.export). Never exported: password hashes,
// temporary passwords, reset tokens, sessions, MFA secrets or recovery codes
// (only whether MFA is enrolled). Technical administration authority grants
// no business data: these reports contain accounts and permissions only.
// Company-wide for CEO and IT Manager; otherwise the actor's own site.
const siteScope = (actor, requested) => (hasCompanyWideAdministration(actor) ? requested ?? null : actor.siteId);
const STATUS = { values: ["ACTIVE", "INACTIVE"], labels: { ACTIVE: "Active", INACTIVE: "Inactive" } };
const A = (id, title, description, requires, filters, render) => ({ id: `access_governance.${id}`, module: "access_governance", category: "ADMINISTRATION", title, description,
  confidentiality: "CONFIDENTIAL", permissions: ["users.export"], requires, scopes: ["site", "company"], filters, render });

async function accounts(actor, f, { workbook }) {
  const { rows } = await pool.query(
    `SELECT u.full_name, u.email, r.name AS role, NOT r.is_system AS custom_role, s.name AS site, d.name AS department, u.is_active, u.must_change_password, u.created_at,
            EXISTS (SELECT 1 FROM user_mfa m WHERE m.user_id = u.id AND m.enabled_at IS NOT NULL) AS mfa, e.employee_code
       FROM users u JOIN roles r ON r.id = u.role_id LEFT JOIN sites s ON s.id = u.site_id LEFT JOIN departments d ON d.id = u.department_id
       LEFT JOIN employees e ON e.user_id = u.id
      WHERE ($1::uuid IS NULL OR u.site_id = $1) AND ($2::boolean IS NULL OR u.is_active = $2)
      ORDER BY u.full_name LIMIT 50001`, [siteScope(actor, f.siteId), f.status ? f.status === "ACTIVE" : null]);
  assertRowLimit(rows);
  tableReport(workbook, { brand: await branding(), title: "User account register", context: f.status ? STATUS.labels[f.status] : "All accounts",
    columns: [{ key: "full_name", header: "Name", width: 26 }, { key: "email", header: "Email", width: 30 }, { key: "role", header: "Role", width: 18 },
      { key: "role_kind", header: "Role type", width: 10 }, { key: "site", header: "Site", width: 18 }, { key: "department", header: "Department", width: 18 },
      { key: "employee_code", header: "Linked employee", width: 14 }, { key: "state", header: "Status", width: 10, fill: (r) => (r.is_active ? null : FILLS.MUTED) },
      { key: "mfa_label", header: "Two-step verification", width: 14 }, { key: "pw", header: "Must change password", width: 12 }, { key: "created_at", header: "Created", type: "datetime", width: 17 }],
    rows: rows.map((r) => ({ ...r, role_kind: r.custom_role ? "Custom" : "System", state: r.is_active ? "Active" : "Inactive", mfa_label: r.mfa ? "Enrolled" : "Not enrolled", pw: r.must_change_password ? "Yes" : "" })),
    summary: [["Active", rows.filter((r) => r.is_active).length], ["Inactive", rows.filter((r) => !r.is_active).length], ["Two-step verification enrolled", rows.filter((r) => r.mfa).length]] });
  return { count: rows.length };
}

async function assignments(actor, f, { workbook }) {
  const { rows } = await pool.query(
    `SELECT r.name AS role, NOT r.is_system AS custom_role, u.full_name, u.email, s.name AS site, u.is_active
       FROM users u JOIN roles r ON r.id = u.role_id LEFT JOIN sites s ON s.id = u.site_id
      WHERE ($1::uuid IS NULL OR u.site_id = $1) ORDER BY r.name, u.full_name LIMIT 50001`, [siteScope(actor, f.siteId)]);
  assertRowLimit(rows);
  tableReport(workbook, { brand: await branding(), title: "Role assignments", context: "Each account's role", freezeColumns: 1,
    columns: [{ key: "role", header: "Role", width: 22 }, { key: "full_name", header: "Name", width: 26 }, { key: "email", header: "Email", width: 30 }, { key: "site", header: "Site", width: 18 },
      { key: "state", header: "Status", width: 10 }], rows: rows.map((r) => ({ ...r, state: r.is_active ? "Active" : "Inactive" })) });
  return { count: rows.length };
}

async function roles(actor, f, { workbook }) {
  const { rows } = await pool.query(
    `SELECT r.name, r.description, r.is_system, r.field_audience, s.name AS site, r.is_active,
            (SELECT count(*)::int FROM users u WHERE u.role_id = r.id AND u.is_active) AS members,
            (SELECT count(*)::int FROM role_permissions rp WHERE rp.role_id = r.id) AS permissions
       FROM roles r LEFT JOIN sites s ON s.id = r.site_id ORDER BY r.is_system DESC, r.name`);
  tableReport(workbook, { brand: await branding(), title: "Role definitions", context: "System and custom roles", freezeColumns: 1,
    columns: [{ key: "name", header: "Role", width: 22 }, { key: "kind", header: "Type", width: 10 }, { key: "description", header: "Description", width: 50 },
      { key: "field_audience", header: "Audience", width: 14 }, { key: "site", header: "Site", width: 18 }, { key: "state", header: "Status", width: 10, fill: (r) => (r.is_active ? null : FILLS.MUTED) },
      { key: "members", header: "Active members", type: "number" }, { key: "permissions", header: "Permissions", type: "number" }],
    rows: rows.map((r) => ({ ...r, kind: r.is_system ? "System" : "Custom", state: r.is_active ? "Active" : "Archived" })),
    summary: [["System roles", rows.filter((r) => r.is_system).length], ["Custom roles", rows.filter((r) => !r.is_system).length]] });
  return { count: rows.length };
}

async function rolePermissions(actor, f, { workbook }) {
  const { rows } = await pool.query(
    `SELECT r.name AS role, NOT r.is_system AS custom_role, p.display_name, p.category, p.code
       FROM role_permissions rp JOIN roles r ON r.id = rp.role_id JOIN permissions p ON p.id = rp.permission_id
      ORDER BY r.name, p.category, p.display_name`);
  tableReport(workbook, { brand: await branding(), title: "Role permissions", context: "What each role grants", freezeColumns: 1,
    columns: [{ key: "role", header: "Role", width: 22 }, { key: "display_name", header: "Permission", width: 34 }, { key: "category", header: "Area", width: 20 }, { key: "code", header: "Code", width: 32 }], rows });
  return { count: rows.length };
}

async function catalog(actor, f, { workbook }) {
  const { rows } = await pool.query("SELECT display_name, description, category, code FROM permissions ORDER BY category, display_name");
  tableReport(workbook, { brand: await branding(), title: "Permission catalogue", context: "Plain-English description of every permission",
    columns: [{ key: "display_name", header: "Permission", width: 32 }, { key: "category", header: "Area", width: 20 }, { key: "description", header: "What it allows", width: 70 }, { key: "code", header: "Code", width: 32 }], rows });
  return { count: rows.length };
}

// Effective permissions exactly as authentication computes them (role
// grants + individual grants − denials), active accounts only.
async function effective(actor, f, { workbook }) {
  const scope = siteScope(actor, f.siteId);
  const [profiles, { rows: perms }, { rows: sites }] = await Promise.all([
    listUserProfiles(), pool.query("SELECT code, display_name, category FROM permissions"), pool.query("SELECT id, name FROM sites"),
  ]);
  const meta = new Map(perms.map((p) => [p.code, p]));
  const siteName = new Map(sites.map((s) => [s.id, s.name]));
  const rows = profiles.filter((u) => u.is_active && (!scope || u.site_id === scope))
    .flatMap((u) => u.permissions.map((code) => ({ name: u.full_name, email: u.email, role: u.role, site: siteName.get(u.site_id) ?? "", permission: meta.get(code)?.display_name ?? code, area: meta.get(code)?.category ?? "", code })))
    .sort((a, b) => a.name.localeCompare(b.name) || a.area.localeCompare(b.area) || a.permission.localeCompare(b.permission));
  assertRowLimit(rows);
  tableReport(workbook, { brand: await branding(), title: "Effective permissions", context: "Role grants plus individual grants, minus individual denials (active accounts)", freezeColumns: 1,
    columns: [{ key: "name", header: "Name", width: 26 }, { key: "email", header: "Email", width: 28 }, { key: "role", header: "Role", width: 18 }, { key: "site", header: "Site", width: 16 },
      { key: "permission", header: "Permission", width: 32 }, { key: "area", header: "Area", width: 18 }, { key: "code", header: "Code", width: 30 }], rows });
  return { count: rows.length };
}

async function overrides(actor, f, { workbook }) {
  const { rows } = await pool.query(
    `SELECT u.full_name, u.email, s.name AS site, o.effect, p.display_name, p.code, g.full_name AS granted_by, o.reason, o.created_at
       FROM user_permission_overrides o JOIN users u ON u.id = o.user_id JOIN permissions p ON p.id = o.permission_id
       LEFT JOIN users g ON g.id = o.granted_by_user_id LEFT JOIN sites s ON s.id = u.site_id
      WHERE ($1::uuid IS NULL OR u.site_id = $1) ORDER BY u.full_name, p.display_name LIMIT 50001`, [siteScope(actor, f.siteId)]);
  assertRowLimit(rows);
  tableReport(workbook, { brand: await branding(), title: "Individual permission overrides", context: "Grants and denials on individual accounts (a denial always wins)", freezeColumns: 1,
    columns: [{ key: "full_name", header: "Name", width: 26 }, { key: "email", header: "Email", width: 28 }, { key: "site", header: "Site", width: 16 },
      { key: "effect", header: "Effect", width: 10, fill: (r) => (r.effect === "DENY" ? FILLS.BAD : FILLS.GOOD) }, { key: "display_name", header: "Permission", width: 30 },
      { key: "code", header: "Code", width: 28 }, { key: "granted_by", header: "By", width: 22 }, { key: "reason", header: "Reason", width: 36 }, { key: "created_at", header: "When", type: "datetime", width: 17 }],
    rows, legend: [["GRANT", "Adds a permission the role doesn't give", FILLS.GOOD], ["DENY", "Removes a permission, even one the role gives", FILLS.BAD]] });
  return { count: rows.length };
}

export const providers = [
  A("accounts", "User account register", "Accounts with role, site, department, linked employee, status and whether two-step verification is enrolled. No passwords or secrets.", ["users.view"], { siteId: {}, status: STATUS }, accounts),
  A("assignments", "Role assignments", "Which role each account holds.", ["users.view"], { siteId: {} }, assignments),
  A("roles", "Role definitions", "System and custom roles with description, audience, site, members and number of permissions.", ["roles.view"], {}, roles),
  A("role-permissions", "Role permissions", "Every permission each role grants, in plain English.", ["roles.view"], {}, rolePermissions),
  A("permission-catalog", "Permission catalogue", "Every permission with its plain-English description.", ["roles.view"], {}, catalog),
  A("effective-permissions", "Effective permissions", "What each active account can actually do after role grants, individual grants and denials.", ["users.view"], { siteId: {} }, effective),
  A("overrides", "Individual permission overrides", "Individual grants and denials, who made them and why.", ["users.view"], { siteId: {} }, overrides),
];
