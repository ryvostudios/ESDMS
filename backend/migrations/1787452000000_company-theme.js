export async function up(pgm) {
  pgm.sql(`
    ALTER TABLE cms_settings DROP CONSTRAINT cms_settings_allowlist;
    ALTER TABLE cms_settings ADD CONSTRAINT cms_settings_allowlist CHECK (
      (category = 'branding' AND key IN ('company.display_name', 'company.short_name', 'company.contact_details',
        'document.company_name', 'company.logo', 'company.app_icon', 'theme.palette')) OR
      (category = 'content' AND key IN ('login.heading', 'login.help', 'dashboard.announcement',
        'support.help', 'maintenance.notice', 'navigation.primary')));
    INSERT INTO cms_settings (key, category, value) VALUES ('theme.palette', 'branding', 'null');
  `);
}

export async function down() {
  throw new Error("Company palette settings are forward-only. Preserve branding and audit history.");
}
