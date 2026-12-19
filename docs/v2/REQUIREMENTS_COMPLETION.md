# Independent completion register

MASTER_SPEC.md is unchanged and authoritative. TRACEABILITY.md retains original
IDs and historical implementation evidence. This register supplies the latest
independent classification rather than silently dropping original requirements.
Current release-revision validation is in CURRENT_STATUS.md and TESTING.md.

| Original requirement / checkpoint | Current local implementation and evidence | Classification |
|---|---|---|
| R3, 9D component architecture/lifecycle | Trusted manifests, permission ownership, gated APIs, 20 implemented/4 planned entries, dependencies and retained pending work; COMPONENT_AUDIT.md and module/accounting regressions | Implemented and independently verified |
| R4, 9A baseline/environment | Independent 1,020 baseline, isolated SCRAM clusters, guarded test targets, actual Git history and requirements reconciliation | Implemented and independently verified |
| R5 PWA | Install guidance, shell-only precache, update/draft safeguards, unit and Chrome verification | Implemented; physical/native acceptance externally blocked |
| R6 administration, 9B | Existing IT Center, controlled theme/navigation, structured notification templates, versioned Help, five typed PDF issuers, preview/default/history/audit; protected authority preserved | Implemented and independently verified |
| R7 attendance, 9C evidence | Private validated PNG/JPEG, size/count bounds, employee/reviewer scope, retained history, backup coverage; large draft batching | Implemented and independently verified |
| R8 entitlement/leave and P-24 | Versioned policies, ledger locking, request conversations, correction reconciliation, per-policy approaching percent and audit/history | Implemented supported rules; official policy choices await company |
| R9 dashboards and 9F | Existing scoped dashboards, 100/500/2,000 benchmarks, exact cursor fix and bounded concurrency/memory diagnostics | Implemented and independently measured within stated sample limits |
| R10 notifications/Action Center | Registered recipients/providers, settings/templates, durable signed jobs and independent reminders | Implemented; real push/verified email separately blocked |
| R11 reports and 9C | Existing 105 preserved; 3 actual-data procurement providers plus backup activity = 109, shared Excel formatting/scope | Implemented and independently verified locally; native Excel externally blocked |
| R12 backup/recovery and 9H | Complete-data predicate, encryption, consistent object inventory, restricted backup role, isolated restoration and side-effect neutralization; PHASE9_RECOVERY.md | Implemented and independently verified locally; live destinations/scheduling blocked |
| R14 UI and 9G | Existing full route/role inventory, five widths, no redesign, new settings controls and recovery authorization | Implemented and independently verified in Chrome |
| R15 security and 9E | Source boundary review, findings/remediation and targeted regressions in PHASE9_SECURITY.md | Locally actionable findings fixed and independently verified |
| R16 tests and 9I | Complete backend/frontend, lint/build, audit, clean migrations, upgrade and restored checks | Implemented and independently verified locally |
| R18–20 release/handover and 9J | Release/rollback, env inventory, custody, integration instructions, guides and draft PR prepared | Local documentation completed; deployment awaiting infrastructure approval |
| R13 / future roadmap | Company Mail, Calendar, Company Files, Inventory/stock ledger, IT Help Desk and other modules | Deferred to separately planned future modules; not implemented |

## Incomplete acceptance and remediation register

Every row below is an acceptance gap, not a claim that simulation is production.
Source references are relative to the repository. No credentials are required for
remaining local documentation/regression work; external actions stay unauthorized.

| Requirement | Current / missing behavior | Sources and dependency | Security implication | Acceptance / proposed remediation |
|---|---|---|---|---|
| X-07 remote/deployment safety | Local branch preserved; Render branch/preview settings unverified | `render.yaml`, `.github/workflows/ci.yml`, RELEASE_PLAN | A push or PR may deploy before review | Company verifies all service/Blueprint branches, auto-deploy and preview settings, then separately authorizes push/PR; no local workaround |
| X-08 recovery custody | Synthetic keys/drill only; no designated company custodians or production keys | `backup` tooling, RECOVERY_KEY_CUSTODY | Unrecoverable loss or unauthorized decryption | Designate CEO + independent IT custodian, approve offline custody, generate approved keys and prove each restores |
| X-04 scheduling | Signed trigger, durable jobs and leased worker tested; no production execution | `shared/jobs`, `modules/backup`, BACKUP §7/12 | A successful HTTP request can mask absent worker/recovery point | Approve scheduler/worker/resources, configure, observe completed verified package, retry and missed-run catch-up |
| X-03 live storage | Provider mocks verified; no authorized live accounts | `cms/cloud-storage`, backup destinations, EXTERNAL_VERIFICATION | OAuth/account binding and historical object availability unproved live | Approve company apps/accounts, use documented scopes, test actual upload/download/hash/disconnect and isolated recovery |
| T-03 Web Push | Dev configuration/protocol mock; real permission/delivery absent | `shared/notifications`, frontend push worker | Lock-screen confidentiality, ownership and click authorization need actual delivery | User grants controlled profile permission; run delivery, click, logout/revocation/device checklist |
| T-05 native Excel | XLSX generation/parsing verified, samples prepared; no safe native visual signoff | `shared/reports`, EXTERNAL_VERIFICATION sample paths | Hidden fields checked automatically, visual/print defects still possible | Review named workbooks in native Excel without closing unrelated user work; record version/OS/results |
| T-02 physical devices/Safari | Responsive Chrome widths only | PWA, route inventory, EXTERNAL_VERIFICATION | Platform permission/install behavior differs | Actual iPhone/Android/Safari signoff with device/version; do not infer from emulation |
| X-05 owner recovery delivery | In-app owner/admin notice and manual handover; verified out-of-band channel missing | `modules/auth/security.service.js`, NOTIFICATIONS | Owner may not learn of privileged recovery | Authorize system email provider separately, implement/verify owner-bound delivery/failure handling before production recovery rollout |
| P-16 mandatory MFA | Enrollment/step-up/recovery safeguards and policy exist; production enforcement off | `mfa-policy.js`, privileged security tests | Lost-device lockout and privileged exposure | Approve rollout, enroll CEO/IT, verify recovery codes/owner delivery and revoke appropriate sessions before approved activation |
| P-01–24 company policies | Supported graphical editors present; official values and some new semantics undecided | COMPANY_CONFIGURATION, OPEN_DECISIONS, HR editors | Invented balances/rules can corrupt earned entitlement | Company signs policy matrix; configure supported rules. Proportional rounding, progress carryover, prorating or working-day rotation alternatives need separately specified implementation if selected |
| T-06 archive identity | Restricted synthetic service actor tested, cannot sign in; production scope unapproved | `backup/archive`, report providers, BACKUP | Technical authority must not imply business export entitlement | Company approves exact provider list/scopes/confidentiality, then authorizes production activation |
| Repository privacy | Read-only lookup confirms public; history scan reports synthetic fixtures | Git tracked history, EXTERNAL_VERIFICATION | Public copies/forks and runbooks persist | Owner approves private conversion and collaborator/integration review; revoke any actual future leaked secret; no unauthorized history rewrite |
| Production capacity/integration | Local bounded samples only; 633 MB concurrent RSS observed | PHASE9_PERFORMANCE | Resource exhaustion, backup disk/child-process memory | Evaluate approved production-equivalent workload and limits; 512 MB unsupported for measured export scenario |
| Final release | Plans prepared; no production configured/deployed smoke test | RELEASE_PLAN, ENVIRONMENT_INVENTORY | Unknown production topology/runtime/storage | Close applicable gates, obtain deployment authorization, verified backup, migrate/runtime checks, smoke tests and observation |

Final local backend/frontend/browser and restored compatibility checks passed.
Supported local Phase 9 acceptance is complete; the external acceptance and company
decisions above remain open. Their evidence must not be inferred from local tests. None of these tables authorizes Phase 10.
