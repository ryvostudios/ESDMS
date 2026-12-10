import { Router } from "express";
import { asyncHandler } from "../http/async-handler.js";
import { JOBS } from "./registry.js";
import { runAll, runJob } from "./runner.js";
import { tick, verifySignedRequest } from "./scheduler.js";

// Entry points for the external scheduler (docs/v2/BACKUP.md §7).
// Machine-to-machine only: no user session or cookie is accepted. Every
// request carries X-ESDMS-Timestamp, X-ESDMS-Nonce and X-ESDMS-Signature
// (HMAC-SHA256 with JOB_RUNNER_TOKEN over "<timestamp>.<nonce>.<body>",
// body = the compact JSON sent). Stale, replayed or unsigned requests, and
// any request while the token is unset, get 404. Runs are recorded in
// job_runs (trigger HTTP); backups are only enqueued for the backup worker.
const router = Router();
const signed = asyncHandler(async (req, res, next) => {
  const refusal = await verifySignedRequest({ timestamp: req.get("x-esdms-timestamp"), nonce: req.get("x-esdms-nonce"), signature: req.get("x-esdms-signature"),
    body: req.body && Object.keys(req.body).length ? JSON.stringify(req.body) : "" });
  if (refusal) return res.status(404).json({ success: false, error: { message: "Not found." } });
  return next();
});

router.post("/tick", signed, asyncHandler(async (req, res) => {
  res.set("Cache-Control", "no-store").json({ success: true, data: await tick({ trigger: "HTTP" }) });
}));
router.post("/run", signed, asyncHandler(async (req, res) => {
  const job = typeof req.body?.job === "string" ? req.body.job : null;
  if (job && !JOBS.some((j) => j.id === job)) return res.status(400).json({ success: false, error: { message: "Unknown job." } });
  const results = job ? [await runJob(job, { trigger: "HTTP" })] : await runAll({ trigger: "HTTP" });
  return res.set("Cache-Control", "no-store").json({ success: true, data: results });
}));
export default router;
