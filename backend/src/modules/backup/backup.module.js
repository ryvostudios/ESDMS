// Trusted, code-defined module manifest (docs/v2/MODULE_REGISTRY.md).
// Backup & Recovery: encrypted disaster-recovery packages, management
// archives, destinations, schedules and retention (docs/v2/BACKUP.md).
// Disabling it stops new backups and the administration screens only;
// existing backups, their metadata and the offline restore procedure stay.
export default Object.freeze({
  id: "backup",
  name: "Backup & Recovery",
  category: "Platform",
  description: "Encrypted recovery backups of the database and private files, management archives, backup destinations, schedules and retention.",
  status: "implemented",
  core: false,
  dependsOn: [],
  siteScoped: false,
  apiPrefixes: ["/backup"],
  permissionPrefixes: ["backup."],
  navigation: [{ path: "/cms/backup", label: "Backup & Recovery" }],
  configuration: [],
  notifications: { entityTypes: ["BACKUP_RUN", "BACKUP_DESTINATION"] },
});
