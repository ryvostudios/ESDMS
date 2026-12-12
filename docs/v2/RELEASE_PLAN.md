# Controlled V2 release plan — preparation only

No deployment, push, PR, merge, staging/production mutation or infrastructure
purchase is authorized by this document. X-07 was resolved for the verified Render
configuration on 2026-12-12 (OPEN_DECISIONS.md) and the feature branch is pushed;
re-verify before creating services or enabling deploys. Local test success
is distinct from live integration and company policy activation.

## Required approvals and environment

1. Verify Render dashboard settings for every frontend/API/worker service and
   Blueprint: repository identity, branch, auto-deploy scope, PR previews and
   preview environments. Confirm feature-branch pushes and PRs cannot deploy.
   Record screenshots/configuration evidence without credentials. `[skip render]`
   is insufficient. Done for the current configuration on 2026-12-12 (X-07):
   only `esdms-app-staging` uses this repository, on `main`, with Auto-Deploy
   and PR Previews off, and there is no ESDMS Blueprint. Repeat this check after
   creating the ESDMS API service or changing any deploy setting, and obtain
   explicit PR/release authority.
2. Confirm repository privacy/collaborators, GitHub Actions and integration
   permissions. Public forks and past public copies are not withdrawn by changing
   visibility. Review history for secrets and revoke any genuine leaked credential
   before considering history remediation. No history rewrite is part of this plan.
3. Approve actual production endpoints, same-site custom domains, TLS, cookie
   scope/proxy settings, database identities and private object storage. Default
   unrelated Render service domains are unsuitable for the current cookies.
4. Designate CEO and a separately authorized IT recovery custodian. Generate
   production recovery keys only through the approved custody procedure. Store
   independently protected offline copies; verify decryptability and identification.
   Never keep the only key in the environment it protects or beside unprotected
   backup ciphertext. Infrastructure encryption keys also need separate custody.
5. Approve production worker/scheduler sizing and destinations. Observe full
   completion, verification, failure alert and retry; an HTTP 200 tick is not a
   successful backup. Read BACKUP §7/§12 and PHASE9_PERFORMANCE first.
   Measured API settings (PHASE9_PERFORMANCE, Phase 9.1): a 1 GiB instance
   with `REPORT_EXPORT_CONCURRENCY=3`, `NODE_OPTIONS=--max-old-space-size=384`
   and `DATABASE_POOL_MAX=10` (peak 564 MB). A 512 MiB instance only with
   `REPORT_EXPORT_CONCURRENCY=1` and `--max-old-space-size=256` (peak 414 MB),
   to be confirmed on the platform before relying on it. The backup worker
   is a separate service: at least 512 MiB of memory (peak 273 MB) and
   temporary disk of at least 2× the package size.
6. Complete verified account-owner recovery notification delivery. Confirm
   privileged enrollment/recovery safeguards and approve the MFA rollout.
7. Obtain HR policy decisions/configuration, native Excel signoff, physical-device
   verification and live company storage integration results. No personal account
   connection substitutes for company authorization.

## Environment and secret boundaries

[ENVIRONMENT_INVENTORY.md](ENVIRONMENT_INVENTORY.md) lists source names only.
Configure ordinary API variables from reviewed production requirements. The API
holds only the restricted runtime `DATABASE_URL`; never its migration owner or
`BACKUP_DATABASE_URL`. Restrict pool size and connection timeout. Use immutable
build/application revision labels and the reviewed same-site origins/timezone.

Secret inventory (values supplied only through approved secret management):

- API: `DATABASE_URL`, `JWT_SECRET`, `SECURITY_MASTER_KEY`, and conditional
  `CLOUD_STORAGE_MASTER_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, provider client secrets,
  `VAPID_PRIVATE_KEY`, `JOB_RUNNER_TOKEN`.
- Release operator only: `MIGRATION_DATABASE_URL`, `ESDMS_RUNTIME_PASSWORD`.
- Backup worker only: `BACKUP_DATABASE_URL`, runtime URL and the minimum
  historical storage/destination secrets it requires. Recipient public keys
  belong in `BACKUP_RECIPIENT_PUBLIC_KEYS`; decryption private keys do not.
- OAuth providers: `DROPBOX_CLIENT_SECRET`, `GOOGLE_DRIVE_CLIENT_SECRET`,
  `ONEDRIVE_CLIENT_SECRET`; corresponding IDs/tenant/redirect origin are public
  configuration with privileged change control.
- VAPID public key/subject and frontend `VITE_API_URL`/revision are public
  configuration. Never put server secrets in any frontend environment variable.

This is conditional inventory, not permission to activate every integration.
Separate environments and secret/key versions. Do not overwrite existing
credentials casually; plan explicit rotation and recovery dependencies.

## Database prerequisites and migration sequence

Use compatible PostgreSQL and client binaries, approved TLS verification and a
restricted API role without superuser, ownership, role-management or migration
rights. Verify grants/RLS/function execution with the release script. Provision
backup SELECT grants separately after new tables. The shared Homebrew cluster
is never an engineering test/restore target.

Current local schema is level 67. V2 Phase 9 forward migrations are:

| Level | Migration | Responsibility |
|---|---|---|
| 61 | `1787450000000_navigation-settings` | Existing CMS navigation setting |
| 62 | `1787451000000_attendance-correction-evidence` | Private evidence references, audit and runtime coverage |
| 63 | `1787452000000_company-theme` | Controlled palette setting |
| 64 | `1787453000000_notification-templates` | Append-only wording versions |
| 65 | `1787454000000_help-content` | Append-only help drafts/publication/history |
| 66 | `1787455000000_official-document-templates` | Typed official document setting |
| 67 | `1787456000000_rotation-approaching-threshold` | Policy display percent and revision |

Before release, compare actual target ledger and physical schema with the
reviewed revision. Do not assume production starts at level 60 or that a ledger
entry proves the schema exists. Preserve original migrations and historical data.

## Release execution sequence after authorization

1. Record signed-off revision and deployable artifacts, dependency lockfiles,
   final regression results, open gates and operators. Freeze unrelated changes.
2. Establish a verified pre-release FULL backup and all private objects using a
   worker compatible with the target's current schema. New code that references
   newly introduced tables must not be used blindly against an older schema.
   Independently test decryptability and restoration with the matched toolchain.
   If no compatible verified backup/rollback rehearsal exists, stop the release.
3. Arrange maintenance/read-only operational state and explicit coordinated module
   transitions. Preserve security/recovery access. Pause approved external workers
   during migration. Preserve queued records; do not erase them for convenience.
4. Run reviewed `npm ci` builds, production configuration validation and
   `npm run db:release` as the authorized release operator. This applies forward
   migrations, provisioning and restricted-runtime verification. Keep owner secrets
   out of API service configuration and logs. Reprovision backup SELECT grants.
5. Deploy the approved application/frontend artifacts only after migration and
   runtime checks succeed. Confirm revision labels, readiness and storage access.
6. Run smoke tests below. Restore module availability explicitly, then re-enable
   approved jobs/schedules and observe their actual results. Verify the first
   post-release full backup and destination copy, preserving earlier recovery points.
7. Monitor errors, saturation, queue age, verified-backup age and authentication
   failures. Record incident owner and the release decision.

## Smoke tests

Use approved synthetic production smoke accounts/records, clearly labelled and
never real employee confidential data. Verify sign-in/MFA, current-session DENY,
IT data ceilings, self/site/department boundaries, employee directory, roster,
attendance draft/finalize/correction, rotation balance/accrual pause, leave
clarification/transfer/decision, Gate Pass/QR, procurement/pricing/IPO/purchasing,
DC/receiving, notification privacy, Action Center, all supported exports, CMS
revision/step-up, private file checksum/download and module read-only behavior.

Check original issued documents remain unchanged, PWA caches contain no API data,
logout blocks access, unsaved forms survive update prompts, cloud status is honest,
archive actor cannot sign in, and backup verification is based on complete data.
Observe scheduled worker completion and external owner notices separately.

## Stop, rollback and incident response

A failed readiness, migration, authorization, financial-accounting, document
integrity or required backup check stops release. Keep operational writes and
external effects paused, preserve logs safely and identify the failed boundary.
Never reset/clean the database or grant extra runtime privileges to get green.

Forward-only migrations are not reversed by reverting application code. Old code
may refuse a newer schema. Prefer a reviewed forward fix against the preserved
schema. Any application rollback must use a version independently proved compatible
with the actual schema. Do not invoke `migrate:down` for these changes.

If full recovery is required, obtain explicit incident authorization, capture a
fresh recovery point of the current state if possible, retain evidence and choose
the approved pre-release package. Restore first to a new isolated target with
compatible recovery tooling, validate records/files/scopes, neutralize side effects
and verify the matched application. Current local CLI deliberately refuses remote
production-style targets. Company operators must separately authorize and rehearse
any provider-specific production transfer/switchover; do not disable local guards.

The recovery tooling's automatic forward-migration step must be considered when
selecting a rollback toolchain. Restoring an old package with newest code upgrades
it; this does not recreate an old-schema rollback. The pre-release rehearsal must
establish the exact matched code/schema/storage/configuration combination and
reconcile any writes after the recovery point before service is reopened.

On suspected compromise, revoke affected sessions/credentials, preserve protected
audit and backup evidence, rotate only the impacted secrets through the approved
process, reconnect providers safely and verify owner notification. Avoid putting
incident secrets or full database/provider errors into tickets or shared reports.

## Future Git workflow — execute only after new authority

First clear X-07 using actual dashboard evidence and confirm the authorized
GitHub identity and repository write access. Review the complete local diff and
commit series, current branch and working tree. Keep user work intact; no reset,
clean, force push or history rewrite is part of this workflow.

After explicit remote-write authorization, the intended commands are:

```sh
git status --short
git branch --show-current
git log --oneline main..feature/esdms-v2-platform
git diff --stat main...feature/esdms-v2-platform
git push -u origin feature/esdms-v2-platform
gh pr create --draft --base main --head feature/esdms-v2-platform --title "ESDMS V2 platform and Phase 9 assurance" --body-file docs/v2/DRAFT_PULL_REQUEST.md
```

Confirm the base branch and approved remote before those future writes. Observe
CI independently. A draft PR is still a remote action and can trigger integrations.
Merge and deployment each require separate authorization and closure of release
gates. These commands were prepared, not executed.
