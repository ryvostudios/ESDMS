export const shorthands = undefined;

// V2 Phase 2F — a company-wide maintenance notice managed in Application
// Content (plain text, same CMS rules as other public content).
export async function up(pgm) {
  pgm.sql(`
    ALTER TABLE cms_settings DROP CONSTRAINT cms_settings_allowlist;
    ALTER TABLE cms_settings ADD CONSTRAINT cms_settings_allowlist CHECK (
      (category='branding' AND key IN ('company.display_name','company.short_name','company.contact_details',
        'document.company_name','company.logo','company.app_icon')) OR
      (category='content' AND key IN ('login.heading','login.help','dashboard.announcement','support.help','maintenance.notice')));
    INSERT INTO cms_settings(key,category,value) VALUES ('maintenance.notice','content','')
      ON CONFLICT (key) DO NOTHING;
  `);
}

export async function down() {
  throw new Error("The maintenance notice setting is forward-only; preserve published content and audit history.");
}
