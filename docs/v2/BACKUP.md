# Backup, disaster recovery and scheduling (V2 Phase 8)

Decisions are recorded as V2-ADR-015. This document is the architecture,
the coverage matrix and the operating contract. Sections marked
*(as built)* are completed during implementation.

## 1. Phase 8A audit: what exists

| Area | Finding | Consequence for Phase 8 |
|---|---|---|
| Database | PostgreSQL 17 (local isolated clusters; Supabase-hosted PostgreSQL in deployment). 104 tables in `public`, ledger `pgmigrations`, extensions `plpgsql` and `pgcrypto`. RLS is enabled on every table with an `esdms_runtime_access` policy. | A logical dump must see every row. The runtime role must not be widened. |
| Database roles | `esdms_runtime` (LOGIN, NOBYPASSRLS, no ownership, no DDL) for the API; migration owner for `db:release`; Supabase platform roles. | A **separate backup identity** is needed (§3). The API never holds its credentials. |
| Release tooling | `npm run db:release` = migrate → `provision-db-roles.sql` → verify runtime. Schema compatibility pins the migration name and count. | A restored database must be re-provisioned and verified with the same tooling. |
| Private files | `STORAGE_PROVIDER` local (dev) or Supabase Storage (deployment), plus company cloud (`cloud:<uuid>` keys: Dropbox and Google Drive, recorded in `cloud_storage_objects` with size and SHA-256). Files are referenced from `gate_pass_files`, `employee_documents`, `employee_profile_photos`, `employee_contracts`, `procurement_documents`, `leave_request_attachments` and `cms_settings` (logo and app icon). | Backups must read through the routed `storageService` so every historical provider stays covered. |
| Write pattern | Stored objects are written once under unique keys. New versions get new keys; superseded objects are removed only through cleanup paths. | Lets the backup pair a database snapshot with the objects it references (§4). |
| Credentials at rest | Cloud OAuth tokens are sealed with AES-256-GCM (`cloud-crypto.js`) under `CLOUD_STORAGE_MASTER_KEY`. MFA secrets are sealed under `SECURITY_MASTER_KEY`. | These keys are **not** in the database, so a restored database is useless without them; they must be recovered separately (§5). |
| Jobs | Phase 6 job registry and runner (`job_runs`, advisory lock, CLI, HMAC-less bearer-token HTTP trigger), plus an in-process 5-minute timer. The notification outbox has its own durable drain. | Reused. Phase 8 adds persistent schedules, signed replay-protected triggers and a separate backup worker. |
| Reports | Phase 7 `runExport(actor, …, { trigger: "ARCHIVE" })` with a documented archive contract. | Management archives call it with a scoped service actor (§6). |
| Hosting | `render.yaml` declares free-plan staging services. Free web services sleep, so an in-process timer can't be relied on. Supabase database backups don't include Storage objects (PRODUCTION_RUNBOOK §2). | A scheduler outside the API process is required (§7). |
| Existing recovery docs | PRODUCTION_RUNBOOK §2 and PLATFORM_DATABASE_ARCHITECTURE §16 describe manual dumps and restores. | Superseded for ESDMS by this document's procedure. Supabase platform backups remain an extra layer. |

## 2. Coverage matrix

| Data | How it's covered |
|---|---|
| All tables in `public` (business records, accounts, roles, permissions, overrides, module states, CMS settings, audit logs, notification outbox and reads, job runs, report history, attendance, leave, rotation ledgers, gate passes, procurement, receiving) | **Included directly**: logical dump of the application schema |
| Schema: tables, constraints, indexes, functions, triggers, RLS policies, sequences | **Included directly** (dump) |
| Migration ledger `pgmigrations` | **Included directly**; the restore checks it against the application revision |
| Extensions (`pgcrypto`) | **Recreated** by the dump (`CREATE EXTENSION`); requires the extension to be available on the target |
| Roles (`esdms_runtime`, backup role) and their passwords | **Recovered separately**: re-provisioned with `provision-db-roles.sql` on the target, never restored from a dump. Dumps are taken `--no-owner --no-privileges` and grants are re-applied |
| Employee documents, contracts, profile photos, leave attachments, gate pass evidence and issued PDFs, procurement documents (IPO, DC, demand PDFs), branding artwork | **Included directly**: every object referenced by the snapshot, read through `storageService` and checksum-verified |
| Objects stored with a past provider (local, Supabase, Dropbox, Google Drive) | **Included**, whichever provider holds them |
| Unreferenced cloud objects (`cleanup_pending`, orphaned uploads) | **Intentionally excluded**: not part of any business record |
| Pending durable jobs (outbox PENDING rows) | **Included** (dump), and **suppressed on restore** (§8.3) so a restored copy never sends messages |
| `CLOUD_STORAGE_MASTER_KEY`, `SECURITY_MASTER_KEY`, `JWT_SECRET`, VAPID keys, `JOB_RUNNER_TOKEN`, OAuth client IDs and secrets, Supabase service key, WhatsApp credentials | **Recovered separately** from the company secret store (§5.3). Never inside a backup |
| Backup recovery private key | **Recovered separately**: held offline by custodians (§5) |
| Render/Supabase service configuration, DNS, domains | **Recovered separately**: infrastructure configuration (`render.yaml`, DEPLOYMENT.md) |
| Application code | **Recovered separately**: Git revision recorded in every manifest |
| Supabase Auth / other applications in the same project | **Unavailable**: not ESDMS data; out of scope |
| Browser push subscriptions | **Included** (table), but they stop working if VAPID keys change; users re-subscribe |
| Sessions | **Included** (`session_version`), but invalidated on restore by rotating `JWT_SECRET` (§8.3) |

## 3. Trust boundaries and identities

| Identity | Used by | Can | Cannot |
|---|---|---|---|
| `esdms_runtime` | API | Business reads and writes under RLS | Dump the database; read backup credentials |
| `esdms_backup` (new, provisioned separately) | Backup worker only | `SELECT` on every application table, with `BYPASSRLS` so the dump is complete; read the migration ledger | Write anything; DDL; log in to the API; manage roles |
| Archive service actor (`archive.service`, new) | Management archive job | Run only its allowlisted reports, at its configured sites, departments and confidentiality ceiling, through `runExport` | Sign in (no password, inactive login); approve, manage roles, IT or CEO authority; dump the database |
| Recovery custodians (people) | Restore procedure | Hold the offline recovery private key; authorize a restore | Nothing in the application by virtue of custody |
| IT Manager / CEO (application) | Backup & Recovery screens | Permissions in §9: configure, start, verify, view, retain | Read backup contents, recovery keys or database credentials through the UI |

- **Why the backup role needs `BYPASSRLS`:** `pg_dump` turns row security off
  and fails rather than silently skipping rows when policies would filter
  them. Without `BYPASSRLS` (or table ownership) a complete dump is
  impossible.
- **Why its read access is fine:** `pg_read_all_data` gives read-only
  access, and nothing about the API changes.
- **Where its credentials live:** `BACKUP_DATABASE_URL` exists only in the
  backup worker's environment. The API process never receives it.
- **How it's created:** the role is provisioned by
  `scripts/provision-backup-role.sql`, run by the infrastructure operator.
  It isn't part of `db:release`, because creating a `BYPASSRLS` role needs
  higher privilege than routine releases.

## 4. Consistency model

1. **One snapshot.** The worker opens a `REPEATABLE READ` transaction as
   `esdms_backup` and calls `pg_export_snapshot()`.
2. **Dump from it.** `pg_dump --snapshot=<id>` dumps exactly that snapshot.
3. **File list from it.** In the same snapshot, the worker lists every
   storage key referenced by business rows. The file list and the database
   come from the same moment.
4. **Copy and verify the files.** Every referenced object is read through
   `storageService` and verified against its recorded SHA-256 and size
   (from the business row or `cloud_storage_objects`).
5. **Missing objects are reported, never skipped.** If an object can't be
   read, or fails its checksum, the backup is recorded **PARTIAL**, with
   the affected references. It is never reported as a complete recovery
   point, and earlier verified backups are kept.
6. **Concurrent changes are safe.** Uploads after the snapshot aren't
   referenced by it, and are covered by the next backup. Replacing a
   document adds a new row and key; the old object is still in the
   snapshot. The only race is an object physically deleted after the
   snapshot, which shows up as PARTIAL.

## 5. Encryption and key custody

### 5.1 Format (ESDMS-BACKUP v1)

- **One data key per backup.** A random 256-bit data key encrypts every
  part of the backup.
- **Chunked AES-256-GCM.** Each part is split into 4 MiB chunks, each
  encrypted with AES-256-GCM (Node `crypto`, OpenSSL).
  - Nonce: a random 8-byte prefix per part plus a 4-byte chunk counter.
  - Additional data binds the format version, backup id, part name,
    chunk index and a final-chunk flag. Truncation, reordering, part
    swapping and tampering all fail authentication.
- **Wrapping the data key** (as in ECIES):
  - for each recipient public key, generate an ephemeral X25519 key pair;
  - derive a wrapping key with HKDF-SHA256 from the shared secret, salted
    with both public keys;
  - encrypt the data key with AES-256-GCM.
- **Several recipients** are allowed, for key rotation and a second
  custodian key.
- **What goes where:**
  - `package.json` (plaintext, non-sensitive): format version, backup id,
    creation time, recipient key ids (SHA-256 of the public key, truncated)
    and wrapped data keys, part names, ciphertext sizes and SHA-256 hashes.
  - `manifest.enc`: the encrypted manifest with file references, logical
    paths, sizes, checksums, record counts, application revision and
    migration level. Nothing sensitive is in plaintext.

### 5.2 Why asymmetric

- **The worker can't decrypt.** It only holds recipient **public** keys
  (`BACKUP_RECIPIENT_PUBLIC_KEYS`). A compromised server or worker can make
  backups but can't decrypt existing ones.
- **The private key lives offline** with custodians.
- **The key is never in the database it protects.** It isn't in any
  backup or any environment the backups depend on.

### 5.3 Custody plan

- **Generate:** `npm run backup:keygen` creates an X25519 key pair, writing
  the private key to a file (mode 600) and printing the public key.
- **Store the private key:** in at least two independent places, for
  example the company password manager and a sealed offline copy held by a
  second custodian. Record the key id.
- **Configure the public key** on the worker. A second custodian key can be
  added as an extra recipient.
- **Rotate:** add the new public key as an extra recipient, keep both for
  at least one retention period, then remove the old one. Old backups
  remain decryptable with the old private key until they age out.
- **If the private key is lost:** every backup encrypted only to it is
  permanently unrecoverable. Generate a new pair immediately and take a
  fresh full backup. Older backups are useless.
- **Recover separately (§2):** `CLOUD_STORAGE_MASTER_KEY`,
  `SECURITY_MASTER_KEY` and the other environment secrets come from the
  same company secret store, independently of ESDMS.

## 6. Two backup categories

| | Management archive | Disaster-recovery backup |
|---|---|---|
| Purpose | Human-readable company records | Restore ESDMS after loss |
| Content | Allowlisted reports via `runExport` (ZIP with checksummed manifest) | Database dump + every referenced private object + manifest |
| Identity | Archive service actor (scoped report permissions) | `esdms_backup` (read-only, `BYPASSRLS`) |
| Encryption | Same ESDMS-BACKUP format | Same format |
| Runs in | Job runner (no database dump credentials needed) | Separate backup worker process |
| Restorable? | No (not a backup) | Yes, with the recovery key |

- **Database-only backups** (optional daily) are labelled DATABASE_ONLY and
  never shown as complete recovery points.
- **Management archives** include nothing unless an administrator
  allowlists it. Compensation, employee documents and procurement pricing
  need the archive actor to be granted those specific report permissions
  (an explicit, audited decision).

## 7. Scheduling

### Options compared (official documentation checked December 2026)

| Option | Reliability | Cost | Duration | Backups need | Verdict |
|---|---|---|---|---|---|
| In-process API timer (current fallback) | Poor: free Render web services sleep; restarts lose timing | Free | Request-bound | Not acceptable: API must not hold backup credentials | Kept only as a best-effort fallback for reminders |
| **Render cron job** running `npm run backup:worker` / `scheduler:tick` | Good; Render delays the next run until the previous one finishes | $1/month minimum per cron service, per-second billing | Up to 12 h per run | Holds `BACKUP_DATABASE_URL` and recipient public keys in its own service | **Recommended** for production (needs approval to create the paid resource) |
| GitHub Actions `schedule` | Medium: runs can be delayed under load; disabled after 60 days without activity in public repositories | Free for public repositories | Hours | Database and cloud credentials would sit in GitHub secrets | Acceptable only for the signed HTTP tick (no backup credentials), not for backups |
| External HTTP pinger (e.g. cron-job.org) calling the signed tick | Medium | Free | Request-bound | Can only trigger and enqueue | Acceptable for reminders and archive enqueueing |
| Company-controlled machine (cron or launchd) running the worker | Depends on the machine | Free | Unlimited | Credentials on a company machine | Acceptable interim option |

### Design (as built in 8G)

- **Durable schedules.** `job_schedules` holds each job's cadence (daily,
  weekly or interval), weekday, local time, timezone, enabled flag, next
  due time and last result.
- **The tick runs due jobs only.** `scheduler:tick` (CLI, or the signed
  HTTP endpoint) runs whatever is due through the existing locked runner.
  - A missed run executes **once** on the next tick (catch-up, not a burst).
  - `job_runs` keys make runs idempotent.
  - Advisory locks stop overlap.
  - Failures retry with exponential backoff up to a limit, then stay
    FAILED and raise a notification.
- **Backups never run in a web request.** The tick only **enqueues**
  `backup_runs`. The backup worker claims queued runs with a lease
  (`FOR UPDATE SKIP LOCKED`, `lease_until`). A crashed worker's run becomes
  claimable again after the lease expires and is retried a bounded number
  of times.
- **Signed HTTP trigger.** `POST /api/v1/system/jobs/tick` requires:
  - an HMAC-SHA256 signature over the timestamp and body with
    `JOB_RUNNER_TOKEN`;
  - a timestamp within 5 minutes;
  - a single-use nonce (stored, so replays are refused).

  Without the token, the endpoint answers 404.
- **Not operational until observed.** Production schedules count as running
  only after an external scheduler is configured and observed running.

## 8. Recovery

### 8.1 Procedure (CLI `npm run backup:restore`)

1. **Choose a backup** (local file or destination download) and read
   `package.json`.
2. **Check the outer integrity:** part sizes and SHA-256 hashes.
3. **Load the recovery private key** from the custodian file, never from an
   environment shared with the application, then unwrap the data key.
4. **Decrypt** the manifest and parts. A wrong key or any tampering fails
   here.
5. **Check compatibility:** the manifest's migration level must not exceed
   what the checked-out code knows.
6. **Check the target:** it must be an empty database on a cluster named
   for restore drills, or pass explicit `--i-understand` guards (§8.2).
7. **Restore the database:** `pg_restore` with `--no-owner
   --no-privileges` as the target owner.
8. **Restore the files** into the target storage directory (local
   provider) under their original keys, verifying every checksum.
9. **Re-provision:** run `provision-db-roles.sql` and verify runtime access.
10. **Migrate if needed:** apply newer forward-only migrations when the code
    is newer.
11. **Neutralize side effects** (§8.3).
12. **Start the API** against the target and verify health and readiness.
13. **Verify** with `backup:verify-restore`: record counts against the
    manifest, sampled records, file checksums and a permission matrix.

### 8.2 Guards

- **Refused targets:** production, staging, the shared Homebrew cluster
  (port 5432) and any non-empty database. The CLI refuses unless the target
  database name matches `^esdms_restore` and the cluster is the isolated
  restore cluster, or an explicit production-restore flag is combined with
  the approvals in the runbook.
- **No restore endpoint.** There is no HTTP restore endpoint.
- **Production restoration is a separate runbook procedure**, requiring:
  - target verification;
  - two people;
  - step-up authentication for the operator;
  - a maintenance window;
  - a fresh backup of the current state;
  - explicit confirmation;
  - a rollback plan.

### 8.3 Side-effect neutralization after restore

- **Outbox:** PENDING and PROCESSING rows are marked `VOID` with reason
  `restored`, so no WhatsApp, push or reminder is sent from history.
- **Cloud connections:** marked `disconnected` (stale OAuth refresh tokens
  are never reused). Credentials are re-established by reconnecting.
- **Job schedules:** disabled until an administrator re-enables them.
- **Sessions:** start with a new `JWT_SECRET`, invalidating all old
  sessions.
- **Push subscriptions:** kept, but nothing is sent until VAPID keys and
  schedules are re-enabled.

## 9. Permissions (as built in 8B)

Listed in §12 once implemented.
