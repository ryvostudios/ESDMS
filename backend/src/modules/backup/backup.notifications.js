// Backup & Recovery notices, to holders of backup.view only. Never a key,
// credential, token, file name or content: the kind of backup at most.
const KIND = { FULL: "full recovery backup", DATABASE_ONLY: "database backup", ARCHIVE: "management archive", VERIFY: "backup verification" };
const kind = (p) => (KIND[p.kind] ? `For the ${KIND[p.kind]}` : null);
const ACCESS = ["backup.view"];
const link = () => "/cms/backup";
export const events = [
  { type: "BACKUP_COMPLETED", module: "backup", category: "SYSTEM", title: "A backup completed and was verified", describe: kind, link, channels: ["IN_APP"], access: ACCESS },
  { type: "BACKUP_FAILED", module: "backup", category: "SYSTEM", title: "A backup failed or is incomplete", describe: kind, link, priority: "HIGH", access: ACCESS },
  { type: "BACKUP_VERIFICATION_FAILED", module: "backup", category: "SYSTEM", title: "A backup couldn't be verified at its destination", describe: kind, link, priority: "HIGH", access: ACCESS },
  { type: "BACKUP_DESTINATION_DISCONNECTED", module: "backup", category: "SYSTEM", title: "A backup destination needs reconnecting", link, priority: "HIGH", access: ACCESS },
  { type: "BACKUP_OVERDUE", module: "backup", category: "SYSTEM", title: "No verified full backup in the last 8 days", describe: (p) => (p.lastVerified ? `Last verified ${p.lastVerified}` : "No verified full backup yet"), link, priority: "HIGH", access: ACCESS },
  { type: "BACKUP_RETENTION_FAILED", module: "backup", category: "SYSTEM", title: "Old backups couldn't be removed", link, access: ACCESS },
  { type: "RECOVERY_VERIFICATION_REQUIRED", module: "backup", category: "SYSTEM", title: "A restore test is due", link, access: ACCESS },
  { type: "SCHEDULED_JOB_FAILED", module: "notifications", category: "SYSTEM", title: "A scheduled job failed repeatedly", describe: (p) => (typeof p.job === "string" && /^[a-z_.-]{3,60}$/.test(p.job) ? p.job : null), link: () => "/cms/notifications", priority: "HIGH" },
];
