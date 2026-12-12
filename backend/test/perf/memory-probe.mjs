// Preloaded into the API child process by the external load test only
// (`node --import ./test/perf/memory-probe.mjs src/server.js`). Appends one
// JSON line every 50 ms: process memory and the database pool's own counts.
// Never loaded by the application itself.
import fs from "node:fs";

const file = process.env.PERF_PROBE_FILE;
let pool = null;
if (file) {
  setTimeout(async () => { ({ default: pool } = await import("../../src/config/database.js")); }, 500).unref();
  setInterval(() => {
    const m = process.memoryUsage();
    fs.appendFileSync(file, `${JSON.stringify({
      t: Date.now(), rss: m.rss, heapUsed: m.heapUsed, heapTotal: m.heapTotal, external: m.external, arrayBuffers: m.arrayBuffers,
      poolTotal: pool?.totalCount ?? null, poolIdle: pool?.idleCount ?? null, poolWaiting: pool?.waitingCount ?? null,
    })}\n`);
  }, 50).unref();
}
