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
| Employee documents, contracts, profile photos, leave attachments, attendance correction evidence (including historically removed evidence), gate pass evidence and issued PDFs, procurement documents (IPO, DC, demand PDFs), branding artwork | Included directly. Every object referenced by the snapshot is read through `storageService` and checksum-verified. |
| Objects stored with a past provider (local, Supabase, Dropbox, Google Drive) | **Included**, whichever provider holds them |
| Unreferenced cloud objects (`cleanup_pending`, orphaned uploads) | **Intentionally excluded**: not part of any business record |
| Pending durable jobs (outbox PENDING rows) | **Included** (dump), and **suppressed on restore** (§8.3) so a restored copy never sends messages |
| `CLOUD_STORAGE_MASTER_KEY`, `SECURITY_MASTER_KEY`, `JWT_SECRET`, VAPID keys, `JOB_RUNNER_TOKEN`, OAuth client IDs and secrets, Supabase service key, WhatsApp credentials | **Recovered separately** from the company secret store (§5.3). Never inside a backup |
| Backup recovery private key | **Recovered separately**: held offline by custodians (§5) |
| Render/Supabase service configuration, DNS, domains | **Recovered separately**: infrastructure configuration (`render.yaml`, DEPLOYMENT.md) |
| Application code | **Recovered separately**: Git revision recorded in every manifest |
| Supabase Auth / other applications in the same project | **Unavailable**: not ESDMS data; out of scope |
| Browser push subscriptions | **Included** (table), automatically revoked on restore; users must re-subscribe |
| Sessions | **Included** (`session_version`), but invalidated automatically by incrementing `session_version`; also rotate `JWT_SECRET` (§8.3) |

| Future employee mailbox contents | **Excluded**: Company Mail is not implemented and requires its own separately approved retention design. |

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
- **Read boundary:** explicit SELECT on application tables and sequences in
  this database’s public schema. The provisioning script revokes
  `pg_read_all_data`, refuses unexpected memberships and preserves existing
  passwords. Re-run provisioning after migrations add application tables.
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
   the affected references. Run-level verification, recovery status, restore
   testing and retention require complete data. A matching uploaded copy of
   an incomplete package only verifies that upload. Earlier verified recovery
   points are kept.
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

### Options compared (official documentation checked December 11, 2026)

| Option | Reliability | Cost | Duration | Backups need | Verdict |
|---|---|---|---|---|---|
| In-process API timer (current fallback) | Poor: free Render web services sleep; restarts lose timing | Free | Request-bound | Not acceptable: API must not hold backup credentials | Kept only as a best-effort fallback for reminders |
| Render Cron Job | Independent of API sleep. Render delays the next run until the previous one completes. | $1/month minimum per cron service, billed for active compute. Render lists entry compute at $0.00016/minute. | Up to 12 hours and no persistent disk. | Needs database, historical object and provider access, and enough ephemeral storage for the dump, encrypted parts and remote verification. | Simplest managed option if the timed drill fits resource bounds. [Cron behavior](https://render.com/docs/cronjobs) [Pricing](https://render.com/pricing) |
| Supabase Cron + `pg_net` | Database schedules can post via HTTP, subject to project availability. Free projects may pause for inactivity. | Free plan $0, Pro starts at $25/month. Additional project and usage charges depend on the account. | Supabase recommends at most 10 minutes per cron job. | An HTTP trigger needs a trusted HMAC signer and a separately running backup worker. Observe the response separately from the database job status. | Consider if there is an approved existing project and worker. [Cron](https://supabase.com/docs/guides/cron) [Async networking](https://supabase.com/docs/guides/database/extensions/pg_net) [Pricing](https://supabase.com/pricing) |
| GitHub Actions `schedule` | Default branch only, with delayed or dropped runs under load. Public workflows can disable after 60 days of repository inactivity. | Standard runners free for public repositories. Private repositories use included minutes and paid overage. | Six-hour GitHub-hosted job limit. | Signed trigger needs a token, network access to the API, and a separate worker. | Secondary trigger option if GitHub release gates are cleared. [Schedule](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule) [Limits](https://docs.github.com/en/actions/reference/limits) [Billing](https://docs.github.com/en/billing/concepts/product-billing/github-actions) |
| Approved company machine using cron or launchd | Depends on uptime, disk, network and operational ownership. | Uses existing infrastructure if available. | Operator controlled. | Can run both commands and access a company-owned private storage mount. | Viable if the company already has a maintained always-on host. |

### Design (as built in 8G)

- **Durable schedules.** `job_schedules` holds each job's cadence (daily,
  weekly or interval), weekday, local time, timezone, enabled flag, next
  due time and last result.
- **The tick runs due jobs only.** `scheduler:tick` (CLI, or the signed
  HTTP endpoint) runs whatever is due through the existing locked runner.
  - A missed run executes **once** on the next tick (catch-up, not a burst).
  - Each due slot is claimed with one conditional `UPDATE` that moves
    `next_due_at` forward, so concurrent ticks run it once.
  - `job_runs` keys and `backup_runs.idempotency_key`
    (`schedule:<kind>:<slot>`) make runs idempotent; a retry reuses its
    original slot (`retry_slot`).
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
6. **Check the target:** it must be an empty `esdms_restore*` database on
   a local isolated cluster (§8.2). There is no override flag.
7. **Restore the database:** `pg_restore` with `--no-owner
   --no-privileges` as the target owner.
8. **Restore the files** into the target storage directory (local
   provider) under their original keys, verifying every checksum.
9. **Neutralize side effects** (§8.3).
10. **Verify** (built into the CLI): every table's row count against the
    manifest and every restored file's SHA-256.
11. **Re-provision and migrate:** the CLI finishes with `db:release`
    against the target (roles, grants, any newer forward-only
    migrations) and writes a fresh runtime password next to the storage
    directory.
12. **Start the API** against the target (new `JWT_SECRET`, `STORAGE_DIR`
    = the restored directory) and check `/api/v1/health/ready`, sign-ins,
    permissions and file downloads (§13).

### 8.2 Guards

- **Refused targets:** any host other than localhost, port 5432 (the
  shared Homebrew cluster), a database name not matching `^esdms_restore`,
  a non-empty database, and a cluster that also hosts non-restore
  databases. There is no production-restore flag in the CLI.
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
- **Queued backups:** cancelled (the backup's own run is captured as
  RUNNING in its snapshot).
- **Sessions:** every account session version is incremented automatically.
  Also start a production recovery with a separately rotated `JWT_SECRET`.
- **Push subscriptions:** revoked automatically; device opt-in must be renewed.


## 9. Permissions (as built)

| Permission | Holders (migration default) | Allows |
|---|---|---|
| `backup.view` | CEO, IT Manager | Backup & Recovery area, status, history, notices |
| `backup.configure` | CEO, IT Manager | Settings, backup schedules, archive report selection and archive identity scope (step-up) |
| `backup.destinations.manage` | CEO, IT Manager | Add (step-up), test, turn off, remove (step-up) destinations |
| `backup.run` | CEO, IT Manager | Queue a backup, cancel a queued one |
| `backup.verify` | CEO, IT Manager | Re-verify a stored copy |
| `backup.retry` | CEO, IT Manager | Retry a failed or incomplete backup |
| `backup.retention.manage` | CEO, IT Manager | Retention preview and apply (step-up) |
| `backup.audit.view` | CEO, IT Manager | Backup audit history |
| `backup.archive.download` | CEO | Download an encrypted management archive (step-up) |
| `backup.recovery.download` | CEO | Download an encrypted recovery package (step-up) |
| `backup.recovery.authorize` | CEO | Record a restore test (step-up); record a recovery authorization (step-up with two-step code) |

Other jobs' schedules (`/api/v1/backup/schedules/:job` for non-backup
jobs) need `notifications.manage`. HR, Upper Management and employees hold
none of these (verified in the browser, §13). Downloads stay encrypted:
opening them needs a custodian's recovery key, which ESDMS never holds.

## 10. Administration (Backup & Recovery area)

System Administration → **Backup & Recovery** (`/cms/backup`, module
`backup`, `moduleGate("backup")`):

- **Recovery status:** last verified full backup and its age, last restore
  test, next full backup, last archive, and plain warnings (no destination,
  schedule off, nothing verified, older than 8 days, never restore-tested,
  destination needing attention).
- **Back up now:** full, database-only or management archive (one queued
  or running per kind).
- **Destinations, schedule, history, retention, settings** as in §9. A
  database-only backup is always labelled as not a complete recovery
  package. Schedules start off and are never switched on by a migration.
- **API:** `GET /api/v1/backup`, `/runs`, `/schedules`, `/archive-scope`,
  `/retention`, `/audit`; `PUT /settings`, `/schedules/:job`,
  `/archive-scope`; `POST /destinations`, `/destinations/:id/{test,remove}`,
  `/runs`, `/runs/:id/{retry,cancel,verify,restore-test,authorize-recovery}`,
  `/retention/apply`; `PATCH /destinations/:id`;
  `GET /runs/:id/download`. Responses carry metadata only.
- **Notices** (to `backup.view` holders, no keys, credentials, tokens or
  file names): BACKUP_COMPLETED (in-app), BACKUP_FAILED,
  BACKUP_VERIFICATION_FAILED, BACKUP_DESTINATION_DISCONNECTED,
  BACKUP_OVERDUE (daily check, no verified full backup in 8 days),
  BACKUP_RETENTION_FAILED, RECOVERY_VERIFICATION_REQUIRED (registered;
  not yet raised automatically), SCHEDULED_JOB_FAILED.
- **Action Center:** failed or incomplete backups, overdue or
  not-configured backups, destinations needing attention, scheduled jobs
  that keep failing.

## 11. Destination setup (not connected to any real company account)

All cloud destinations reuse the encrypted connection records of
Integrations → Cloud Storage (`CLOUD_STORAGE_MASTER_KEY`,
`CLOUD_STORAGE_OAUTH_ORIGIN`; callback
`<origin>/api/v1/cms/cloud-storage/<provider>/callback`). Backups go to the
folder named on the destination; ESDMS lists and deletes only folders
matching its own package names and never creates sharing links.

| Provider | App registration | Scopes | Upload |
|---|---|---|---|
| Dropbox | `DROPBOX_CLIENT_ID`, `DROPBOX_CLIENT_SECRET`; PKCE | `files.content.write files.content.read files.metadata.read account_info.read` | Upload sessions above 8 MiB; verified by Dropbox content hash |
| Google Drive | `GOOGLE_DRIVE_CLIENT_ID`, `GOOGLE_DRIVE_CLIENT_SECRET` | `drive.file` (only files ESDMS created) | Resumable upload, 8 MiB chunks; verified by MD5 and size |
| OneDrive (work/school) | Entra app: `ONEDRIVE_CLIENT_ID`, `ONEDRIVE_CLIENT_SECRET`, `ONEDRIVE_TENANT` (default `organizations`); PKCE | `offline_access User.Read Files.ReadWrite` (delegated; no mail or calendar scopes) | Upload sessions in 10 MiB fragments (multiple of 320 KiB); verified by streaming back and comparing SHA-256 |
| Local folder | `BACKUP_LOCAL_DESTINATION_ROOT` on the worker | — | Copy; verified by SHA-256. Development and company-machine use only |

A OneDrive connection is for backups only; activating it as operational
file storage is refused. Status: **mock-tested only** (HTTP mocks for
chunking, Retry-After, 401/507/429/5xx classification, network failure,
host checks and ESDMS-only listing). No live provider account was used.

## 12. Worker and scheduler setup

Worker process (never the API), from a scheduler or a company machine.
The operator creates `esdms_backup` once with
`scripts/provision-backup-role.sql`; afterwards every `db:release` re-grants
it `SELECT` on tables and sequences added by new migrations (it never
creates or alters the role):

```
BACKUP_DATABASE_URL=postgresql://esdms_backup:...@host/db   # scripts/provision-backup-role.sql
BACKUP_RECIPIENT_PUBLIC_KEYS=esdms-backup-pub-1:...          # npm run backup:keygen (one per custodian, comma-separated)
BACKUP_WORK_DIR=/private/tmp/dir                             # plaintext lives here only while encrypting
BACKUP_LOCAL_DESTINATION_ROOT=...                            # only for local destinations
npm run backup:worker
```

After X-07 and X-04 are approved, use one Render Cron Job if the isolated
production-size drill demonstrates enough memory, temporary disk and execution
time. Select the approved release branch and backend root. Build with
`npm ci` and ensure the worker image includes compatible PostgreSQL client
tools. Configure the restricted runtime and backup DB connections, historical
storage access, approved outbound destination credentials, recipient public
keys and work-directory path in the worker service secret settings. A remote
worker cannot read files on the API's local volume.

Start with a UTC interval of `*/15 * * * *`, and run
`npm run scheduler:tick && npm run backup:worker`. Review the interval against
the company recovery objective and normal run duration. Use an external
heartbeat based on verified full backup age and worker failure. Validate
connectivity and a manual encrypted package before enabling approved schedules.
Then observe a scheduled tick, queued run, worker lease and terminal recovery
result with complete data and a verified destination. Rehearse a missed tick
and interrupted worker so operators know how retries and alerts appear.

If separated, the lightweight trigger can run
`npm run scheduler:tick -- --http https://<api>` with only a
`JOB_RUNNER_TOKEN` of at least 32 characters. It signs a fresh request, checks
the HTTP response and reports any due-job failure. Completion is verified by
the backup result from the independent worker. X-04 remains open.

Worker resources (Phase 9.1, separate production-mode process, 2,000
employees plus 40 MiB of files, local): 6 s, 70 MB encrypted, worker peak RSS
273 MB, `pg_dump` 28 MB, temporary disk 115 MB, one database connection.
Give it at least 512 MiB of memory and temporary disk of at least 2× the
expected package (PHASE9_PERFORMANCE).

## 13. Recovery drill (8L, 10 December 2026, isolated clusters)

Data: the dev cluster (port 55433) with 40 added synthetic employees and
120 synthetic stored documents (26.9 MB). Restore target: the restore
cluster (port 55434). Nothing touched production, staging or port 5432.

| Step | Result |
|---|---|
| Full backup through `backup:worker` (`esdms_backup` identity, local destination) | COMPLETED and verified; 120 files, 0 missing; 27.5 MB encrypted (database 0.63 MB, files 26.9 MB); generation + upload + verification 0.51 s, process 1.24 s |
| Restore CLI from the destination copy with the offline dev key | 110 tables, 1036 rows, 120/120 files checksum-verified; 1.03 s (database 0.41 s, re-provisioning 0.40 s) |
| Restored API (`/health/ready`) | ready, schema 60/60, runtime access and sign-in serving healthy |
| Sign-ins on the restored copy | IT, HR, Upper Management, employee: 200; CEO: password accepted, two-step challenge issued; archive identity and a wrong password: 401 |
| Permissions on the restored copy | Backup & Recovery: IT 200; HR, UM, employee 403. Employee list as employee 403 |
| Files through the restored API | 5/5 documents downloaded with matching SHA-256 |
| DENY preserved (second drill with a synthetic DENY on HR `employees.view`) | Present after restore; HR gets 403 on `/employees` and document downloads; second restore 1.13 s |
| Source after the drill | Unchanged (row counts, run status) |
| Negative tests (each on a fresh empty target, 0 tables left) | non-empty target, port 5432, name `esdms_production`, remote host, wrong key, tampered database part, missing files part, truncated files part: all refused |
| Management archive (scoped identity, 6 reports) | COMPLETED, 0.72 s; decrypted samples for T-05 in `~/ESDMS-review/T-05-phase8-management-archive/` (outside the repository) |

Observed for this data size: RTO about 1.3 s of restore plus API start;
RPO is the time since the last verified backup (defaults: daily database
backup, weekly full). Production timings will scale with data and file
volume and have not been measured. The drill's restore test was not
recorded in the application (that needs the CEO's step-up with a two-step
code).

## 14. Status

| Item | Status |
|---|---|
| Backup generation, encryption, file coverage, PARTIAL marking | Implemented, tested locally |
| Local destination | Implemented, tested locally and in the drill |
| Dropbox, Google Drive, OneDrive destinations | Implemented, **mock-tested only** |
| Durable scheduler, signed tick | Implemented, tested locally; **no external scheduler configured** |
| Archive identity | Implemented, tested locally (synthetic); not activated in production |
| Retention | Implemented, tested locally (local destination) |
| Isolated restore and drill | Performed locally (§13) |
| Web Push with dev VAPID keys | Protocol-level check: app `deliverPush` → `web-push` → local HTTPS stand-in; VAPID JWT signature valid, aes128gcm payload decrypted, no secrets. **No real browser, iPhone or Android delivery verified** |
| Production backups, schedules, keys, cloud accounts | **Not set up** (needs approval and custodians) |

## Phase 9 independent recovery checkpoint — 2026-12-11

Dedicated source cluster 55435 and restore cluster 55436 were identified by
server-reported data directory, port and database list before use. Synthetic
level-60 source upgraded to level 66 with an existing CMS value preserved.
A complete encrypted package restored 113 tables, 920 rows and 2/2 referenced
private files in 0.99 s including runtime role provisioning. Pending outbox
rows were voided (3), account session versions advanced (17), cloud connections
and schedules neutralized. Push subscriptions are now revoked too.

This is an intermediate drill. Representative officially issued documents,
restored application sign-in and the expanded authorization matrix remain to
be exercised before expanded Phase 9 recovery acceptance. Private evidence is
under `~/.esdms-pg/phase9.jipMOr5e/`, with the exact drill path in
`drill-directory`. Keys there are synthetic local drill keys, not production
keys. No production credentials were created or replaced.

The expanded independent Phase 9 drill is recorded in
[PHASE9_RECOVERY.md](PHASE9_RECOVERY.md): level 67, 113 tables, 936 rows, five
private files, 56 restored HTTP checks, seven download checksums and source
fingerprint preservation. It supersedes the intermediate Phase 9 checkpoint
for those acceptance cases. Live cloud recovery remains unverified.


The approved-custody procedure is prepared in
[RECOVERY_KEY_CUSTODY.md](RECOVERY_KEY_CUSTODY.md). It explicitly distinguishes
multi-recipient encryption from cryptographic two-person approval and covers
rotation, departure, lost keys, emergency access and retained historical packages.
Backup activity is available as a metadata-only registered report under existing
backup audit/view permissions; report contents never include recovery keys or
private archive contents.
