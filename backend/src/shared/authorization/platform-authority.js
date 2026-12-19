// The two protected platform roles. Role-NAME checks belong here and in
// users.authorization.js only (docs/v2/DECISIONS.md V2-ADR-006/007).
export const CEO_ROLE = "CEO";
export const IT_MANAGER_ROLE = "IT_MANAGER";

// Company-wide APPLICATION ADMINISTRATION (users, roles, modules, CMS audit).
// Deliberately not used for business-data scope: the IT Manager sees no
// employee, compensation or procurement data by virtue of this role.
export function hasCompanyWideAdministration(actor) {
  return actor.role === CEO_ROLE || actor.role === IT_MANAGER_ROLE;
}
