import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";

const runner = fileURLToPath(new URL("../scripts/run-tests-with-disposable-db.js", import.meta.url));

function runGuard(mode, databaseUrl, adminUrl = databaseUrl) {
  return spawnSync(process.execPath, [runner], {
    encoding: "utf8",
    timeout: 3000,
    env: {
      ...process.env,
      DOTENV_CONFIG_PATH: "/dev/null",
      ESDMS_TEST_DATABASE_MODE: mode,
      DATABASE_URL: databaseUrl,
      TEST_DATABASE_ADMIN_URL: adminUrl,
    },
  });
}

test("provided mode rejects the actual test destination before connecting", () => {
  const result = runGuard("provided", "postgresql://synthetic@localhost:55433/esdms_dev",
    "postgresql://synthetic@localhost:55432/eset_test");
  assert.equal(result.status, 1, result.error?.message);
  assert.match(result.stderr, /unsafe database name "esdms_dev"/);
});

test("the test guard rejects URL settings that could change the checked destination", () => {
  const result = runGuard("disposable", "postgresql://synthetic@localhost:55432/eset_test?port=55433");
  assert.equal(result.status, 1, result.error?.message);
  assert.match(result.stderr, /without query parameters or fragments/);
});
