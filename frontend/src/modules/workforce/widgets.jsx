import { Link } from "react-router-dom";
import { useState } from "react";
import { useAuth } from "../../core/auth/AuthContext.jsx";
import styles from "../../core/dashboard/Dashboard.module.css";
import { apiClient } from "../../core/api/client.js";
import { downloadBlob } from "../../shared/utilities/download.js";

// Employee: personal records and personal reports (own data only; the
// server checks every download).
export function MyRecordsWidget() {
  const { user, hasPermission } = useAuth();
  const [error, setError] = useState(null);
  const year = new Date().getFullYear();
  const reports = [
    hasPermission("leave.self.view") && ["My leave history", "/leave/reports/employee", "my_leave.xlsx"],
    hasPermission("rotation.self.view") && ["My rotation history", "/rotation/reports/employee", "my_rotation.xlsx"],
    hasPermission("attendance.self.view") && user.siteId && ["My attendance this year", `/attendance/reports/employee?siteId=${user.siteId}&from=${year}-01-01&to=${new Date().toLocaleDateString("en-CA")}&employeeId=${user.employeeId}`, "my_attendance.xlsx"],
  ].filter(Boolean);
  return (
    <>
      <div className={styles.links}>
        <Link className={styles.link} to="/workforce/me?tab=Documents">My documents</Link>
        {hasPermission("profile.self.view") && <Link className={styles.link} to="/workforce/me?tab=Profile">My profile</Link>}
        <Link className={styles.link} to="/workforce/me?tab=Contracts">My contracts</Link>
      </div>
      {reports.length > 0 && (
        <ul className={styles.list} aria-label="My reports">
          {reports.map(([label, path, file]) => (
            <li key={path} className={styles.item}>
              <span>{label}</span>
              <button type="button" className={styles.link} onClick={async () => { setError(null); try { await downloadBlob(await apiClient.getBlob(path), file); } catch (e) { setError(e.message); } }}>Download</button>
            </li>
          ))}
        </ul>
      )}
      {error && <p className={styles.error} role="alert">{error}</p>}
    </>
  );
}
