import "dotenv/config";
import pool from "../src/config/database.js";
import { runAll, runJob } from "../src/shared/jobs/runner.js";

// npm run jobs:run [-- <job-id>]  — run registered jobs once (idempotent).
const id = process.argv[2];
const results = id ? [await runJob(id, { trigger: "CLI" })] : await runAll({ trigger: "CLI" });
for (const r of results) console.log(`${r.job}: ${r.status ?? `skipped (${r.skipped})`}`);
await pool.end();
process.exit(results.some((r) => r.status === "FAILED") ? 1 : 0);
