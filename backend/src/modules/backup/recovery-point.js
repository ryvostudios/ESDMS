// A complete data package with a verified destination is usable even if a
// second destination failed (run PARTIAL). Missing-object packages never are.
// Trusted SQL shared by status, retention, reminders, actions and reports.
export const VERIFIED_FULL_POINT_SQL = "kind = 'FULL' AND summary -> 'complete' = 'true'::jsonb AND verified_at IS NOT NULL AND status IN ('COMPLETED','PARTIAL')";
