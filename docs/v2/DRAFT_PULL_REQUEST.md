# Draft only — ESDMS V2 modular platform and independent Phase 9 assurance

This file is preparation, not an opened PR. X-07 prohibits push/PR/merge/deploy.

ESDMS V2 adds independently managed components, scoped workforce self-service,
attendance, rotation/leave entitlement accounting, notifications/Action Center,
central reports and encrypted disaster recovery. Phase 9 completes the existing
IT Administration Center with validated theme/navigation, notification templates,
versioned Help and controlled PDF templates. It adds correction evidence, recorded
procurement history/comparison/carry-forward reports, audited HR approaching
thresholds and metadata-only backup activity. There are 109 registered reports.

Security corrections include consistent disposable DB targeting, complete-data
recovery-point classification across status/retention/warnings, restricted backup
reader grants, restore URL/session/push isolation, department-scoped historical
prices, export admission cleanup, atomic MFA enrollment, enrollment step-up,
protected-role recovery revalidation and patched ExcelJS unzipper. Exact event
cursor timestamps prevent stalled bulk accrual; large attendance sheets save in
revision-protected batches with partial-failure recovery.

Architecture stays a trusted-registry modular monolith: 20 implemented components,
4 planned entries, 5 protected. Backend lifecycle gates remain authoritative.
No executable plugins or administrator-authored SQL/CSS/HTML were added. No
Company Mail, Outlook Calendar or Company Files implementation is included.

Schema level 67 uses preserved forward migrations. Phase 9 adds levels 61–67:
navigation, correction evidence, palette, notification templates, Help, official
PDF templates and rotation display settings. Permission registration and grants
must be reviewed through the complete V2 migration range; latest P-24 and backup
report reuse existing permissions. See RELEASE_PLAN.md for sequence and actual
schema compatibility. Reverting application code alone cannot reverse schema.

Validation evidence and final counts belong to TESTING.md and CURRENT_STATUS.md;
never paste a historical result as verification for a changed revision. Recovery
restored 113 tables/936 rows/5 files, matched 23 table fingerprints and passed 56
API plus 7 authorized download checksum checks. Five PDF types were raster-reviewed;
QR preview decoded. Benchmarks cover 100/500/2,000 employees and bounded concurrent
exports; the observed workload does not support a 512 MB instance.

Required external gates remain: Render branch/preview safety, production identity
and secrets, custodians/keys, live storage, approved scheduler plus worker and
observed completion, actual push/device delivery, native Excel, verified owner
recovery notice, approved privileged MFA rollout, official HR policies, production
archive scope, privacy approval and final deployment authorization. Moderate
transitive advisories remain documented with reachability limits.

Stop on failed readiness, scope/confidentiality, accounting, document-integrity or
backup checks. Prefer a reviewed forward fix. Any rollback/recovery needs matched
application/schema/tooling, verified complete private storage and explicit incident
authority. Read RELEASE_PLAN.md before any future write to remote infrastructure.
