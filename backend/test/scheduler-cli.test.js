import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { signRequest } from "../src/shared/jobs/scheduler-signature.js";

const execute = promisify(execFile);
const script = fileURLToPath(new URL("../scripts/scheduler-tick.js", import.meta.url));

test("HTTP scheduler CLI needs only a signing token and reports job failures", async (t) => {
  const token = randomBytes(32).toString("hex");
  const env = { PATH: process.env.PATH, DOTENV_CONFIG_PATH: "/dev/null", JOB_RUNNER_TOKEN: token };
  let jobStatus = "SUCCEEDED";
  let signedCalls = 0;
  const server = createServer((req, res) => {
    const timestamp = req.headers["x-esdms-timestamp"];
    const nonce = req.headers["x-esdms-nonce"];
    const signature = timestamp && nonce && signRequest("", token, { timestamp, nonce }).signature;
    if (req.method !== "POST" || req.url !== "/api/v1/system/jobs/tick" || !signature || req.headers["x-esdms-signature"] !== signature) {
      res.writeHead(400).end();
      return;
    }
    signedCalls += 1;
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ success: true, data: [{ status: jobStatus }] }));
  });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = `http://127.0.0.1:${server.address().port}`;
  const args = [script, "--http", origin];
  const opts = { env, timeout: 5_000 };

  const success = await execute(process.execPath, args, opts);
  assert.match(success.stdout, /1 job result\(s\), 0 failed/);
  jobStatus = "FAILED";
  await assert.rejects(execute(process.execPath, args, opts), { code: 1, stdout: /1 job result\(s\), 1 failed/ });
  assert.equal(signedCalls, 2);
});
