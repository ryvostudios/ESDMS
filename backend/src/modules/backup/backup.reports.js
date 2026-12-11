import config from "../../config/env.js";
import { VERIFIED_FULL_POINT_SQL } from "./recovery-point.js";
import pool from "../../config/database.js";
import { ForbiddenError } from "../../shared/errors/app-error.js";
import { assertRowLimit, MAX_ROWS } from "../../shared/reports/filters.js";
import { branding, tableReport } from "../../shared/reports/workbook.js";

// Administrative metadata only. Recovery contents, credentials, destinations,
// storage paths, key identifiers and error payloads never enter the workbook.
export const providers = [{
  id: "backup.activity", module: "backup", category: "ADMINISTRATION", title: "Backup and recovery activity",
  description: "Recorded backup attempts, completion, verification and restore-test timestamps without recovery contents or credentials.",
  confidentiality: "INTERNAL", permissions: ["backup.audit.view"], requires: ["backup.view"], scopes: ["company"],
  filters: { period: { default: "CURRENT_MONTH", maxDays: 731 }, kind: { values: ["FULL","DATABASE_ONLY","ARCHIVE"] } },
  render: async (actor, filters, { workbook }) => {
    if (!actor.permissions.has("backup.audit.view") || !actor.permissions.has("backup.view")) throw new ForbiddenError();
    const { rows } = await pool.query(`SELECT id,kind,trigger,status,created_at,finished_at,verified_at,restore_tested_at,
        size_bytes,file_count,files_missing,
        CASE WHEN ${VERIFIED_FULL_POINT_SQL}
          THEN 'Verified full recovery point' ELSE 'Not a verified full recovery point' END AS recovery
      FROM backup_runs WHERE created_at >= ($1::date::timestamp AT TIME ZONE $5) AND created_at < (($2::date + 1)::timestamp AT TIME ZONE $5)
        AND ($3::text IS NULL OR kind=$3) ORDER BY created_at DESC,id DESC LIMIT $4`,
      [filters.from,filters.to,filters.kind??null,MAX_ROWS+1,config.appTimezone]);
    assertRowLimit(rows);
    tableReport(workbook,{brand:await branding(),title:"Backup and recovery activity",context:`${filters.from} to ${filters.to} · administrative metadata only`,columns:[
      {key:"id",header:"Run reference",width:38},{key:"kind",header:"Kind",width:17},{key:"trigger",header:"Trigger",width:12},
      {key:"status",header:"Status",width:22},{key:"created_at",header:"Requested",type:"datetime",width:21},
      {key:"finished_at",header:"Finished",type:"datetime",width:21},{key:"verified_at",header:"Verified",type:"datetime",width:21},
      {key:"restore_tested_at",header:"Restore test recorded",type:"datetime",width:21},{key:"size_bytes",header:"Encrypted bytes",type:"number",width:19},
      {key:"file_count",header:"Files",type:"number",width:10},{key:"files_missing",header:"Missing files",type:"number",width:14},
      {key:"recovery",header:"Recovery classification",width:38},
    ],rows:rows.map(r=>({...r,size_bytes:r.size_bytes===null?null:Number(r.size_bytes)}))});
    return {count:rows.length};
  },
}];
