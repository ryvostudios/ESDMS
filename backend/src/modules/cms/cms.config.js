// Grouped into one Administration Center (V2.1); order within a group is kept.
export const AREAS = [
  { id: 'overview', group: 'Overview & system', label: 'System Overview', permissions: ['cms.system.view'] },
  { id: 'organization', group: 'Organization & configuration', label: 'Organization', permissions: ['departments.manage', 'positions.manage'] },
  // V2.1 Phase C.
  { id: 'sites', group: 'Organization & configuration', label: 'Sites', permissions: ['sites.manage'] },
  { id: 'option-lists', group: 'Organization & configuration', label: 'Option Lists', permissions: ['business_options.manage'] },
  { id: 'units', group: 'Organization & configuration', label: 'Units of Measure', permissions: ['units_of_measure.manage'] },
  { id: 'users', group: 'People & access', label: 'Users & Access', permissions: ['users.view'] },
  { id: 'roles', group: 'People & access', label: 'Roles & Permissions', permissions: ['roles.view', 'roles.manage'] },
  { id: 'it-authority', group: 'People & access', label: 'IT Manager Authority', permissions: ['it_authority.request', 'it_authority.approve'] },
  { id: 'security', group: 'People & access', label: 'Password Recovery & MFA', permissions: ['security.recovery.initiate', 'security.mfa.manage'] },
  { id: 'permissions', group: 'People & access', label: 'Permission Catalog', permissions: ['cms.permissions.view', 'cms.permissions.manage'] },
  { id: 'workforce', group: 'Organization & configuration', label: 'Workforce Configuration', permissions: ['workforce.configuration.manage', 'employment_types.manage', 'rotation.manage', 'leave.manage'] },
  { id: 'branding', group: 'Branding & content', label: 'Branding', permissions: ['cms.branding.manage'] },
  { id: 'content', group: 'Branding & content', label: 'Application Content', permissions: ['cms.content.manage'] },
  { id: 'help', group: 'Branding & content', label: 'Help Content', permissions: ['cms.content.manage'] },
  { id: 'integrations', group: 'Data & records', label: 'Integrations', permissions: ['cms.integrations.view','cms.integrations.manage'] },
  { id: 'audit', group: 'Overview & system', label: 'Audit Center', permissions: ['cms.audit.view'] },
  { id: 'security-monitoring', group: 'Overview & system', label: 'Security Monitoring', permissions: ['cms.audit.view'] },
  { id: 'modules', group: 'Overview & system', label: 'Module Management', permissions: ['modules.view', 'modules.manage'] },
  { id: 'system', group: 'Overview & system', label: 'System', permissions: ['cms.system.view'] },
  { id: 'dashboards', group: 'Organization & configuration', label: 'Dashboards', permissions: ['dashboard.configure'] },
  { id: 'notifications', group: 'Organization & configuration', label: 'Notification Management', permissions: ['notifications.manage'] },
  { id: 'backup', group: 'Data & records', label: 'Backup & Recovery', permissions: ['backup.view'] },
  // V2.1 Phase A: withdrawn documents (restorable).
  { id: 'recycle-bin', group: 'Data & records', label: 'Recycle Bin', permissions: ['employee_documents.withdraw'] },
  // V2.1 Phase E.
  { id: 'data-management', group: 'Data & records', label: 'Data Management', permissions: ['data_management.view'] },
  { id: 'retention', group: 'Data & records', label: 'Retention & Legal Holds', permissions: ['retention.manage'] },
];
export const SETTINGS = Object.freeze({
  'company.display_name': { category:'branding', label:'Company display name', description:'Public company name on the sign-in screen. Does not change issued documents.', max:150, min:1 },
  'company.short_name': { category:'branding', label:'Company short name', description:'Public company name on small screens.', max:60, min:1 },
  'company.contact_details': { category:'branding', label:'Company contact details', description:'Public contact line printed under the company name on newly generated documents. Issued documents keep the details they were issued with.', max:500, min:0 },
  'document.company_name': { category:'branding', label:'Document issuer name', description:'Company name printed on newly generated business documents (Gate Pass, IPO, Delivery Challan, Demand List). Issued documents keep the name they were issued with.', max:150, min:1 },
  // Written only by the logo endpoints; its stored value is never returned to clients.
  'company.logo': { category:'branding', label:'Application & Document Logo', description:'Used on the sign-in screen, in the application navigation and on newly generated E-Set business documents. Also used as the browser tab icon when no custom App Icon is set. Issued documents keep the logo they were issued with.', managed:true },
  'company.app_icon': { category:'branding', label:'Browser Tab & App Icon', description:'Optional. Controls the browser tab icon (favicon), the Apple touch icon and the installed app (PWA) icon. Without a custom icon, the Application & Document Logo is used.', managed:true },
  'login.heading': { category:'content', label:'Sign-in heading', description:'Public heading on the sign-in form.', max:100, min:1 },
  'login.help': { category:'content', label:'Sign-in help', description:'Public explanatory text below the sign-in heading.', max:500, min:0 },
  'dashboard.announcement': { category:'content', label:'Dashboard announcement', description:'Public company announcement displayed in the authenticated application. Do not enter confidential information.', max:1000, min:0 },
  'support.help': { category:'content', label:'Support information', description:'Public support instructions displayed in the application.', max:500, min:0 },
  'maintenance.notice': { category:'content', label:'Maintenance notice', description:'Public, company-wide notice shown on the sign-in screen and at the top of every page (for example a planned maintenance window). Leave empty to hide it. Use Module Management to actually restrict modules.', max:300, min:0 },
});
