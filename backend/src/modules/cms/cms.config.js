export const AREAS = [
  { id: 'organization', label: 'Organization', permissions: ['departments.manage', 'positions.manage'] },
  { id: 'users', label: 'Users & Access', permissions: ['users.view'] },
  { id: 'roles', label: 'Roles & Permissions', permissions: ['roles.view', 'roles.manage'] },
  { id: 'it-authority', label: 'IT Manager Authority', permissions: ['it_authority.request', 'it_authority.approve'] },
  { id: 'security', label: 'Password Recovery & MFA', permissions: ['security.recovery.initiate', 'security.mfa.manage'] },
  { id: 'permissions', label: 'Permission Catalog', permissions: ['cms.permissions.view', 'cms.permissions.manage'] },
  { id: 'workforce', label: 'Workforce Configuration', permissions: ['workforce.configuration.manage', 'employment_types.manage', 'rotation.manage', 'leave.manage'] },
  { id: 'branding', label: 'Branding', permissions: ['cms.branding.manage'] },
  { id: 'content', label: 'Application Content', permissions: ['cms.content.manage'] },
  { id: 'integrations', label: 'Integrations', permissions: ['cms.integrations.view','cms.integrations.manage'] },
  { id: 'audit', label: 'Audit Center', permissions: ['cms.audit.view'] },
  { id: 'modules', label: 'Module Management', permissions: ['modules.view', 'modules.manage'] },
  { id: 'system', label: 'System', permissions: ['cms.system.view'] },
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
});
