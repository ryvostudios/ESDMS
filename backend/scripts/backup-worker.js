import "dotenv/config";
import pool from "../src/config/database.js";
import { work } from "../src/modules/backup/backup-worker.js";

// npm run backup:worker — processes queued backups and verification
// requests once, then exits (run it from the external scheduler, e.g. a
// Render cron job, a few minutes after the scheduler tick). Needs, in THIS
// process only: DATABASE_URL (runtime), BACKUP_DATABASE_URL (esdms_backup),
// BACKUP_RECIPIENT_PUBLIC_KEYS, storage and cloud settings, and for local
// destinations BACKUP_LOCAL_DESTINATION_ROOT.
const results = await work({ maxRuns: Number(process.env.BACKUP_WORKER_MAX_RUNS ?? 5) });
for (const r of results) console.log(`${r.kind} ${r.id}: ${r.status}`);
if (!results.length) console.log("No queued backups.");
await pool.end();
process.exit(results.some((r) => ["FAILED", "PARTIAL", "VERIFICATION_FAILED"].includes(r.status)) ? 1 : 0);
