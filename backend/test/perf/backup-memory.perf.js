import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import pg from "pg";
import pool from "../../src/config/database.js";
import { startTestServer, seedUsers } from "../setup.js";
import { storageService } from "../../src/shared/storage/storage-service.js";
import { generateRecoveryKeyPair } from "../../src/modules/backup/backup-crypto.js";
import { generateRecoveryPackage, verifyPackageDir } from "../../src/modules/backup/backup-generator.js";

// Run only through the guarded disposable runner, never against source/dev DBs.
// NODE_OPTIONS=--expose-gc npm test -- test/perf/backup-memory.perf.js
let server, temporary, role, url;
const storedKeys=[];
const FILES=Number(process.env.PERF_BACKUP_FILES ?? 20);
const BYTES=2*1024*1024;
before(async () => {
  assert.ok(Number.isInteger(FILES)&&FILES>=1&&FILES<=100);
  server=await startTestServer();const users=await seedUsers();
  temporary=await fs.mkdtemp(path.join(os.tmpdir(),"esdms-backup-memory-"));await fs.chmod(temporary,0o700);
  role="phase9_perf_backup_"+crypto.randomBytes(4).toString("hex");const pw=crypto.randomBytes(24).toString("hex");
  await pool.query(`CREATE ROLE ${role} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION BYPASSRLS NOINHERIT PASSWORD '${pw}'`);
  await pool.query(`GRANT USAGE ON SCHEMA public TO ${role}`);
  await pool.query(`GRANT SELECT ON ALL TABLES IN SCHEMA public TO ${role}`);
  await pool.query(`GRANT SELECT ON ALL SEQUENCES IN SCHEMA public TO ${role}`);
  url=new URL(process.env.DATABASE_URL);url.username=role;url.password=pw;
  const employee=(await pool.query("INSERT INTO employees(employee_code,full_legal_name,primary_site_id,joining_date,created_by_user_id) VALUES($1,'Synthetic backup memory fixture',$2,'2026-01-01',$3) RETURNING id",['PERFBK-'+Date.now(),users.mainSite,users.hr])).rows[0].id;
  const type=(await pool.query("INSERT INTO employee_document_types(name,hr_can_view) VALUES($1,true) RETURNING id",['Synthetic binary backup load '+Date.now()])).rows[0].id;
  for(let i=0;i<FILES;i++){
    const stored=await storageService.save(crypto.randomBytes(BYTES),{namespace:"workforce",gatePassId:employee,category:"backup-perf",extension:"bin"});storedKeys.push(stored.storageKey);
    // Binary objects exercise recovery I/O, not the upload type validator.
    await pool.query(`INSERT INTO employee_documents(employee_id,document_type_id,version,storage_key,mime_type,size_bytes,checksum_sha256,uploaded_by_user_id)
      VALUES($1,$2,$3,$4,'application/octet-stream',$5,$6,$7)`,[employee,type,i+1,stored.storageKey,stored.sizeBytes,stored.checksumSha256,users.hr]);
  }
});
after(async () => {
  for(const key of storedKeys)await storageService.remove(key);
  if(temporary)await fs.rm(temporary,{recursive:true,force:true});
  if(role){await pool.query(`DROP OWNED BY ${pg.escapeIdentifier(role)}`);await pool.query(`DROP ROLE ${pg.escapeIdentifier(role)}`);}
  await server?.close();await pool.end();
});
test("Phase 9 full backup memory with synthetic private objects",async()=>{
  global.gc?.();const before=process.memoryUsage();let peak={...before};let stage="start";const stagePeaks={};
  const sample=()=>{const m=process.memoryUsage();for(const k of Object.keys(m))peak[k]=Math.max(peak[k],m[k]);stagePeaks[stage]=Math.max(stagePeaks[stage]??0,m.rss);};
  const timer=setInterval(sample,10);const keys=generateRecoveryKeyPair();const start=performance.now();let result;
  try{result=await generateRecoveryPackage({kind:"FULL",backupDatabaseUrl:url.toString(),recipients:[keys.publicKey],storage:storageService,outDir:path.join(temporary,"package"),appRevision:"phase9-perf",onStage:async s=>{sample();stage=s;}});}
  finally{sample();clearInterval(timer);}
  assert.equal(result.summary.complete,true);assert.equal(result.summary.files,FILES);assert.equal(result.summary.fileBytes,FILES*BYTES);
  await verifyPackageDir(path.join(temporary,"package"));
  const elapsed=performance.now()-start;global.gc?.();await new Promise(r=>setImmediate(r));global.gc?.();
  const mb=m=>Object.fromEntries(Object.entries(m).map(([k,v])=>[k,Math.round(v/1048576)]));
  console.log(JSON.stringify({measurement:"full backup",files:FILES,fileBytes:FILES*BYTES,encryptedBytes:result.sizeBytes,milliseconds:Math.round(elapsed),baselineMB:mb(before),peakMB:mb(peak),afterGcMB:mb(process.memoryUsage()),stagePeakRssMB:mb(stagePeaks),includesPgDumpChildMemory:false}));
});
