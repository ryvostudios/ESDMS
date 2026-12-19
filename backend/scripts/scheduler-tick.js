import "dotenv/config";
import { signRequest } from "../src/shared/jobs/scheduler-signature.js";

// npm run scheduler:tick                 run due schedules in this process
// npm run scheduler:tick -- --http <api> sign and POST /api/v1/system/jobs/tick
//                                        (for an external scheduler that holds
//                                        only JOB_RUNNER_TOKEN)
const i = process.argv.indexOf("--http");
if (i > 0) {
  const base = process.argv[i + 1];
  const token = process.env.JOB_RUNNER_TOKEN;
  const origin = typeof base === "string" && URL.canParse(base) ? new URL(base) : null;
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(origin?.hostname);
  const validProtocol = origin?.protocol === "https:" || (loopback && origin.protocol === "http:");
  if (!validProtocol || origin.username || origin.password || origin.pathname !== "/" || origin.search || origin.hash || !token || token.length < 32) {
    console.error("Set JOB_RUNNER_TOKEN and pass a bare HTTPS API origin (HTTP is supported on loopback).");
    process.exit(2);
  }
  try {
    const { timestamp, nonce, signature } = signRequest("", token);
    const response = await fetch(new URL("/api/v1/system/jobs/tick", origin), {
      method: "POST",
      headers: { "X-ESDMS-Timestamp": timestamp, "X-ESDMS-Nonce": nonce, "X-ESDMS-Signature": signature },
      redirect: "error",
      signal: AbortSignal.timeout(90_000),
    });
    if (!response.ok) {
      console.error(`Scheduler trigger failed (HTTP ${response.status}).`);
      process.exit(1);
    }
    const result = await response.json();
    if (result.success !== true || !Array.isArray(result.data)) throw new Error("Invalid scheduler response");
    const failures = result.data.filter((job) => job.status === "FAILED").length;
    console.log(`Scheduler tick returned ${result.data.length} job result(s), ${failures} failed.`);
    process.exit(failures ? 1 : 0);
  } catch {
    console.error("Scheduler trigger could not be completed.");
    process.exit(1);
  }
}
const { default: pool } = await import("../src/config/database.js");
const { tick } = await import("../src/shared/jobs/scheduler.js");
try {
  const results = await tick({ trigger: "CLI" });
  for (const r of results) console.log(`${r.job}: ${r.status}${r.skipped ? ` (${r.skipped})` : ""}`);
  if (!results.length) console.log("Nothing was due.");
  process.exitCode = results.some((r) => r.status === "FAILED") ? 1 : 0;
} finally {
  await pool.end();
}
