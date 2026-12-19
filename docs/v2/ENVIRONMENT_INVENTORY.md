# Environment name inventory

Names only; no credential values. This inventory is generated from source and
example files. Presence here does not imply every variable belongs on the API
or must be enabled. Test/reset/bootstrap names are operator-only. Review the
release plan and provider setup for conditional requirements.

| Name | Referenced by |
|---|---|
| `API_PUBLIC_URL` | `backend/.env.example`, `backend/src/config/env.js` |
| `APP_PUBLIC_URL` | `backend/.env.example`, `backend/src/config/env.js` |
| `APP_TIMEZONE` | `backend/.env.example`, `backend/src/config/env.js`, `backend/src/modules/gate-pass/gate-pass.actions.js` |
| `BACKUP_DATABASE_URL` | `backend/src/modules/backup/backup-worker.js` |
| `BACKUP_LOCAL_DESTINATION_ROOT` | `backend/src/modules/backup/backup-worker.js`, `backend/src/modules/backup/backup.service.js` |
| `BACKUP_RECIPIENT_PUBLIC_KEYS` | `backend/src/modules/backup/backup-worker.js` |
| `BACKUP_WORKER_MAX_RUNS` | `backend/scripts/backup-worker.js` |
| `BACKUP_WORK_DIR` | `backend/src/modules/backup/backup-generator.js`, `backend/src/modules/backup/backup-restore.js`, `backend/src/modules/backup/backup-worker.js` and others |
| `BUILD_REVISION` | `backend/.env.example`, `backend/src/config/env.js`, `backend/src/modules/backup/backup-worker.js` |
| `CLOUD_STORAGE_KEY_VERSION` | `backend/.env.example`, `backend/src/shared/storage/cloud-config.js` |
| `CLOUD_STORAGE_MASTER_KEY` | `backend/.env.example`, `backend/src/shared/storage/cloud-config.js` |
| `CLOUD_STORAGE_OAUTH_ORIGIN` | `backend/.env.example`, `backend/src/shared/storage/cloud-config.js` |
| `COOKIE_DOMAIN` | `backend/.env.example`, `backend/src/config/env.js` |
| `DATABASE_CONNECTION_TIMEOUT_MS` | `backend/.env.example` |
| `DATABASE_POOL_MAX` | `backend/.env.example` |
| `DATABASE_URL` | `backend/.env.example`, `backend/scripts/bootstrap-it-manager.js`, `backend/scripts/reset-operational-data.js` and others |
| `DROPBOX_CLIENT_ID` | `backend/.env.example`, `backend/src/shared/storage/cloud-config.js` |
| `DROPBOX_CLIENT_SECRET` | `backend/.env.example`, `backend/src/shared/storage/cloud-config.js` |
| `ESDMS_ORIGINAL_CEO_EMAIL` | `backend/scripts/bootstrap-it-manager.js`, `backend/scripts/reset-operational-data.js` |
| `ESDMS_RESET_BACKUP_CONFIRMED` | `backend/scripts/reset-operational-data.js` |
| `ESDMS_RESET_CONFIRM` | `backend/scripts/reset-operational-data.js` |
| `ESDMS_SMOKE_BASE_URL` | `backend/scripts/verify-deployment.js` |
| `ESDMS_SMOKE_EMAIL` | `backend/scripts/verify-deployment.js` |
| `ESDMS_SMOKE_PASSWORD` | `backend/scripts/verify-deployment.js` |
| `ESDMS_TEST_DATABASE_MODE` | `backend/scripts/run-tests-with-disposable-db.js` |
| `FRONTEND_ORIGIN` | `backend/.env.example`, `backend/src/config/env.js` |
| `GOOGLE_DRIVE_CLIENT_ID` | `backend/.env.example`, `backend/src/shared/storage/cloud-config.js` |
| `GOOGLE_DRIVE_CLIENT_SECRET` | `backend/.env.example`, `backend/src/shared/storage/cloud-config.js` |
| `HOST` | `backend/.env.example`, `backend/src/config/env.js` |
| `IT_MANAGER_EMAIL` | `backend/scripts/bootstrap-it-manager.js` |
| `JOB_RUNNER_TOKEN` | `backend/.env.example`, `backend/scripts/scheduler-tick.js`, `backend/src/shared/jobs/runner.js` and others |
| `JWT_EXPIRES_IN` | `backend/.env.example`, `backend/src/config/env.js` |
| `JWT_SECRET` | `backend/.env.example` |
| `MFA_REQUIRED_ROLES` | `backend/.env.example`, `backend/src/shared/security/mfa-policy.js` |
| `MIGRATION_DATABASE_URL` | `backend/.env.example` |
| `NODE_ENV` | `backend/.env.example`, `backend/scripts/reset-operational-data.js`, `backend/src/config/env.js` and others |
| `ONEDRIVE_CLIENT_ID` | `backend/src/shared/storage/cloud-config.js` |
| `ONEDRIVE_CLIENT_SECRET` | `backend/src/shared/storage/cloud-config.js` |
| `ONEDRIVE_TENANT` | `backend/src/shared/storage/cloud-config.js` |
| `PATH` | `backend/scripts/backup-restore.js`, `backend/src/modules/backup/backup-generator.js` |
| `PORT` | `backend/.env.example`, `backend/src/config/env.js` |
| `RENDER_GIT_COMMIT` | `backend/src/config/env.js` |
| `RESTORE_DATABASE_URL` | `backend/scripts/backup-restore.js` |
| `SECURITY_KEY_VERSION` | `backend/.env.example`, `backend/src/modules/auth/security.service.js` |
| `SECURITY_MASTER_KEY` | `backend/.env.example`, `backend/src/modules/auth/security.service.js`, `backend/src/modules/cms/overview.service.js` |
| `STORAGE_DIR` | `backend/.env.example`, `backend/scripts/reset-operational-data.js`, `backend/src/config/env.js` |
| `STORAGE_PROVIDER` | `backend/.env.example`, `backend/scripts/reset-operational-data.js`, `backend/src/config/env.js` |
| `SUPABASE_SERVICE_ROLE_KEY` | `backend/.env.example`, `backend/src/config/env.js` |
| `SUPABASE_STORAGE_BUCKET` | `backend/.env.example`, `backend/src/config/env.js` |
| `SUPABASE_STORAGE_TIMEOUT_MS` | `backend/.env.example`, `backend/src/config/env.js` |
| `SUPABASE_URL` | `backend/.env.example`, `backend/src/config/env.js` |
| `TEST_DATABASE_ADMIN_URL` | `backend/scripts/run-tests-with-disposable-db.js` |
| `TRUST_PROXY_HOPS` | `backend/.env.example`, `backend/src/config/env.js` |
| `VAPID_PRIVATE_KEY` | `backend/.env.example`, `backend/src/shared/notifications/push.service.js` |
| `VAPID_PUBLIC_KEY` | `backend/.env.example`, `backend/src/shared/notifications/push.service.js` |
| `VAPID_SUBJECT` | `backend/.env.example`, `backend/src/shared/notifications/push.service.js` |
| `VITE_API_URL` | `frontend/.env.example`, `frontend/src/core/config/env.js` |
| `VITE_APP_TIMEZONE` | `frontend/.env.example`, `frontend/src/core/config/env.js` |
| `VITE_BUILD_REVISION` | `frontend/.env.example`, `frontend/src/core/config/env.js`, `frontend/src/modules/cms/CmsPage.jsx` and others |
| `WHATSAPP_ACCESS_TOKEN` | `backend/src/config/env.js` |
| `WHATSAPP_API_BASE_URL` | `backend/src/config/env.js` |
| `WHATSAPP_API_VERSION` | `backend/src/config/env.js` |
| `WHATSAPP_BUSINESS_ACCOUNT_ID` | `backend/src/config/env.js` |
| `WHATSAPP_DEPARTMENT_DESTINATION` | `backend/src/config/env.js` |
| `WHATSAPP_ENABLED` | `backend/src/config/env.js` |
| `WHATSAPP_IPO_DESTINATION` | `backend/src/config/env.js` |
| `WHATSAPP_PHONE_NUMBER_ID` | `backend/src/config/env.js` |
