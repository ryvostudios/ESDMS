import { test } from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { createRequire } from "node:module";
import ExcelJS from "exceljs";

// GHSA-2756-j7rr-9464 (unzipper <=0.12.3, zip slip in Extract) is pulled in by
// exceljs's streaming WorkbookReader only. ESDMS parses uploads with the
// in-memory JSZip path (workbook.xlsx.load) behind assertBoundedZip and the
// multipart byte limit. These guards fail if that ever changes
// (docs/v2/DECISIONS.md V2-ADR-003).
const root = path.resolve(import.meta.dirname, "..");

async function sourceFiles(dir) {
  const out = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await sourceFiles(full)));
    else if (entry.name.endsWith(".js")) out.push(full);
  }
  return out;
}

test("no ESDMS source uses unzipper or the exceljs streaming reader", async () => {
  const offenders = [];
  for (const dir of ["src", "scripts"]) {
    for (const file of await sourceFiles(path.join(root, dir))) {
      const text = await readFile(file, "utf8");
      if (/unzipper|WorkbookReader|stream\.xlsx|xlsx\.read(File)?\(/.test(text)) offenders.push(path.relative(root, file));
    }
  }
  assert.deepEqual(offenders, []);
});

test("workbook.xlsx.load parses without exercising unzipper", async () => {
  const require = createRequire(import.meta.url);
  const unzipperEntry = require.resolve("unzipper");
  const unzipper = require(unzipperEntry);
  const calls = [];
  for (const name of ["Parse", "Extract", "Open"]) {
    const original = unzipper[name];
    if (typeof original !== "function") continue;
    unzipper[name] = new Proxy(original, { apply(target, self, args) { calls.push(name); return Reflect.apply(target, self, args); } });
  }
  const source = new ExcelJS.Workbook();
  source.addWorksheet("Employees").addRow(["Employee ID", "Full Name"]);
  const loaded = new ExcelJS.Workbook();
  await loaded.xlsx.load(await source.xlsx.writeBuffer(), { ignoreNodes: ["dataValidations"] });
  assert.equal(loaded.getWorksheet("Employees").getCell("A1").value, "Employee ID");
  assert.deepEqual(calls, []);
});
