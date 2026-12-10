import "dotenv/config";
import pool from "../src/config/database.js";
import { signRequest, tick } from "../src/shared/jobs/scheduler.js";

// npm run scheduler:tick                 run due schedules in this process
// npm run scheduler:tick -- --http <api> sign and POST /api/v1/system/jobs/tick
//                                        (for an external scheduler that holds
//                                        only JOB_RUNNER_TOKEN)
const i = process.argv.indexOf("--http");
if (i > 0) {
  const base = process.argv[i + 1];
  const token = process.env.JOB_RUNNER_TOKEN;
  if (!base || !token) { console.error("usage: JOB_RUNNER_TOKEN=... npm run scheduler:tick -- --http https://api.example.com"); process.exit(2); }
  const sig = signRequest("", token);
  const r = await fetch(new URL("/api/v1/system/jobs/tick", base), { method: "POST", headers: { "X-ESDMS-Timestamp": sig.timestamp, "X-ESDMS-Nonce": sig.nonce, "X-ESDMS-Signature": sig.signature } });
  console.log(r.status, (await r.text()).slice(0, 2000));
  process.exit(r.ok ? 0 : 1);
}
const results = await tick({ trigger: "CLI" });
for (const r of results) console.log(`${r.job}: ${r.status}${r.skipped ? ` (${r.skipped})` : ""}`);
if (!results.length) console.log("Nothing was due.");
await pool.end();
process.exit(results.some((r) => r.status === "FAILED") ? 1 : 0);
