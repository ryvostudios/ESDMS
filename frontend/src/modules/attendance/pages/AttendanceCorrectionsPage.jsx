import { useEffect, useState } from "react";
import { useAuth } from "../../../core/auth/AuthContext.jsx";
import { Button } from "../../../shared/components/Button.jsx";
import { Input, Select } from "../../../shared/components/FormField.jsx";
import { ErrorState, LoadingState } from "../../../shared/components/StatePanel.jsx";
import { attendanceApi } from "../api.js";
import { AttendanceTabs } from "../components/AttendanceTabs.jsx";
import { CorrectionEvidence } from "../components/CorrectionEvidence.jsx";
import styles from "./Attendance.module.css";

// Review employees' correction requests. The server allows exactly one
// decision per request and never lets anyone decide their own.
export function AttendanceCorrectionsPage() {
  const { hasPermission } = useAuth();
  const [status, setStatus] = useState("PENDING");
  const [rows, setRows] = useState(null);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [remarks, setRemarks] = useState({});
  const [reloadKey, setReloadKey] = useState(0);
  const canReview = hasPermission("attendance.corrections.review");

  useEffect(() => {
    let active = true;
    attendanceApi.corrections(status || undefined).then((r) => { if (active) { setRows(r.data); setError(""); } }).catch((e) => active && setError(e.message));
    return () => { active = false; };
  }, [status, reloadKey]);

  async function decide(id, decision) {
    setMessage("");
    try {
      await attendanceApi.decide(id, { decision, ...(remarks[id]?.trim() ? { remarks: remarks[id] } : {}) });
      setMessage(decision === "APPROVE" ? "Correction approved and applied." : "Correction rejected.");
      setReloadKey((k) => k + 1);
    } catch (e) {
      setMessage(e.message);
    }
  }

  return (
    <div className={styles.page}>
      <AttendanceTabs />
      <div className={styles.controls}>
        <label className={styles.control}>Show
          <Select value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="PENDING">Pending</option><option value="APPROVED">Approved</option><option value="REJECTED">Rejected</option><option value="WITHDRAWN">Withdrawn</option><option value="">All</option>
          </Select>
        </label>
      </div>
      {message && <p className={styles.notice} role="status">{message}</p>}
      {error && <ErrorState message={error} />}
      {!error && !rows && <LoadingState message="Loading corrections…" />}
      {rows && rows.length === 0 && <p className={styles.empty}>No correction requests here.</p>}
      {rows && rows.length > 0 && (
        <ul className={styles.roster}>
          {rows.map((row) => (
            <li key={row.id} className={styles.row}>
              <div>
                <div className={styles.name}>{row.full_legal_name} <span className={styles.meta}>{row.employee_code} · {row.site_name}</span></div>
                <div>{row.attendance_date}: <strong>{row.current_status ?? "Unmarked"}</strong> → <strong>{row.requested_status}</strong></div>
                <div className={styles.meta}>“{row.explanation}”{row.evidence_note ? ` · ${row.evidence_note}` : ""}</div>
                {canReview && <CorrectionEvidence requestId={row.id} />}
                {row.status !== "PENDING" && <div className={styles.meta}>{row.status.toLowerCase()}{row.reviewed_by ? ` by ${row.reviewed_by}` : ""}{row.review_remarks ? `: ${row.review_remarks}` : ""}</div>}
              </div>
              {row.status === "PENDING" && canReview && (
                <div className={styles.marking}>
                  <Input aria-label={`Note for ${row.full_legal_name}`} placeholder="Note to the employee (optional)" maxLength={500} value={remarks[row.id] ?? ""} onChange={(e) => setRemarks({ ...remarks, [row.id]: e.target.value })} />
                  <div className={styles.statusButtons}>
                    <Button onClick={() => decide(row.id, "APPROVE")}>Approve</Button>
                    <Button variant="secondary" onClick={() => decide(row.id, "REJECT")}>Reject</Button>
                  </div>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
