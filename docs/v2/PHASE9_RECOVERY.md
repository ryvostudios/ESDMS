# Independent expanded recovery verification

## Environment and source protection

On 2026-12-11 the source identified itself as database `esdms_phase9_review`,
port 55435, data directory `~/.esdms-pg/phase9.jipMOr5e/data`. The restore
cluster identified port 55436 and `~/.esdms-pg/phase9-restore.RcjAwxVj/data`.
Its database list contained only postgres and explicitly named restore databases.
The new target `esdms_restore_phase9_final_1796984402218` was created empty and
passed the CLI isolation guard. No source database was dropped or restored over.

Additional synthetic test identities, DENY, module state and a nonfunctional
push subscription were prepared before freezing source fingerprints. No real
accounts were used. The document processor's SYSTEM-only drain persisted the
synthetic issued PDFs without invoking external message channels. Existing
passwords were preserved. The backup read identity was a new randomly named
synthetic login with explicit SELECT grants; no existing credential was changed.

Private commands, manifests and machine-readable evidence are in the directory
named by `~/.esdms-pg/phase9.jipMOr5e/final-drill-directory`. The entry scripts are
`final-recovery.mjs` and `restored-http-checks.mjs`. They are local harnesses,
not production setup scripts. Their keys are synthetic drill keys only.

## Actual measurements

| Check | Result |
|---|---|
| Schema | 67 migrations, latest `1787456000000_rotation-approaching-threshold` |
| Database | 113 tables, 936 rows, dump 627,156 bytes |
| Required private objects | 5/5, 496,170 bytes, zero missing |
| Encrypted parts | 1,129,073 bytes |
| Package generation | 0.285 seconds |
| CLI restoration and provisioning | 1.15 seconds |
| Restore database step | 0.56 seconds |
| Reprovision and runtime verification | 0.50 seconds |
| Representative table comparisons | 23 matched source fingerprints |
| Source after backup/restore | All frozen representative fingerprints unchanged |
| Restored API checks | 56 passed, zero failed |
| Authorized download checksum checks | 7 passed |

These small local data timings are not a production recovery-time commitment.
The five unique objects are an employee document, correction image evidence,
issued Gate Pass PDF, issued IPO PDF and issued Delivery Challan PDF. Multiple
roles downloaded some of the same objects, hence seven download checks.

## Coverage and authorization

The database manifest checks every application table. Additional exact table
fingerprints covered employees, attendance records, corrections, evidence,
rotation enrollment and lots, leave requests and conversation, employee documents,
Gate Pass/files, material demands/pricing, IPO/purchase events, issued procurement
documents, Delivery Challans, receipts, custom roles and role permissions,
individual overrides, module states and governance audit.

Restored sign-in and profile reads passed for employee, HR, UM, CEO, IT Manager,
Admin, Team Lead, other-department and other-site Team Leads, custom Admin Lead,
custom Procurement, denied HR and other-site HR. Employee directory reads were
refused for employee, IT Manager and explicitly denied HR. Employee self-view,
HR/UM/CEO directory access and authorized conversation/rotation reads passed.
Other-site employee/conversation/evidence and other-department procurement/DC
identifiers were refused. IT could manage backup metadata but could not read
employee records, evidence or the financial PDF. DENY also blocked the employee
document download. Receiving history and custom role capabilities survived.

Health/readiness returned 200 using the restricted restored runtime login.
All seven HTTP downloads matched the recorded SHA-256, including all three
issued PDFs. Logout invalidated the restored employee session.

## External side effects

The CLI advanced all 19 account session versions, revoked the one synthetic
push subscription and voided one pending outbox item. An actual source session
cookie was refused by the restored application even with the same signing key.
Checks found zero enabled schedules, live push subscriptions, actionable pending
outbox rows or connected cloud credentials after neutralization. No job timer
or external delivery worker started in the restored test application.

Wrong-key, tamper, incomplete-package, unsafe host/default-port/name and URL
routing-override cases have targeted regression coverage in `backup.test.js`.
The fresh target passed the normal CLI guard, and existing nonempty restore
copies are preserved. The final complete backend regression passed 1,044/1,044 and revalidated these
negative cases after the latest source changes.

## Limitations and production gates

No live cloud destination or historical cloud object was present in this drill.
Cloud restoration remains covered by local provider mocks, with explicit
re-registration guidance for recovered cloud objects. Live provider verification,
production resource sizing, approved scheduler/worker, offline custody, separate
infrastructure secrets and final release authorization remain prerequisites.
There is no production or staging restoration claim.


Latest-code compatibility rerun passed all 56 HTTP checks and seven authorized
file checksums again after the security, report and event-cursor changes. The
runtime target independently identified database
`esdms_restore_phase9_final_1796984402218` on port 55436. A direct query to
`pgmigrations` was refused to the runtime login as intended; no grant was added.
Application readiness passed through its supported restricted interface.
