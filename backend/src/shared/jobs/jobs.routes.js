import { Router } from "express";
import { asyncHandler } from "../http/async-handler.js";
import { JOBS } from "./registry.js";
import { runAll, runJob, schedulerAuthorized } from "./runner.js";

// Entry point for the Phase 8 external scheduler. Machine-to-machine only:
// a bearer JOB_RUNNER_TOKEN (no user session, no cookies). Disabled (404)
// when the token isn't configured. Each run is recorded in job_runs
// (trigger HTTP); there is no user actor to audit.
const router = Router();
router.post("/run", asyncHandler(async (req, res) => {
  if (!schedulerAuthorized(req.get("authorization"))) return res.status(404).json({ success: false, error: { message: "Not found." } });
  const job = typeof req.body?.job === "string" ? req.body.job : null;
  if (job && !JOBS.some((j) => j.id === job)) return res.status(400).json({ success: false, error: { message: "Unknown job." } });
  const results = job ? [await runJob(job, { trigger: "HTTP" })] : await runAll({ trigger: "HTTP" });
  res.set("Cache-Control", "no-store").json({ success: true, data: results });
}));
export default router;
