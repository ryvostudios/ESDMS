# External verification and owner checklist

No production or personal account connection was performed. Credentials and
permissions must come from authorized company owners. An implemented interface,
HTTP mock or synthetic payload does not establish live delivery/connectivity.

| Gate | Actual status | Required evidence to close |
|---|---|---|
| X-07 GitHub/Render | Open; no write/deploy performed | Verify every service branch/autodeploy/PR-preview and Blueprint preview setting, then approve Git workflow. |
| X-08 recovery custody | Only synthetic local keys used | Name CEO and separate IT custodian, approve custody, generate/protect production keys and rehearse access/restore. |
| X-04 scheduler/worker | Durable signed scheduler and local worker tested | Approve host/resources/cost, configure both trigger and worker, observe complete verified scheduled backup and missed/interrupted-run handling. |
| X-03 Google Drive/OneDrive/Dropbox | Implemented, local HTTP mocks; no company account | Approved provider registration/account, consent, upload/verify/download/retention/disconnect and restored-object checks. |
| T-03 Web Push | Protocol stand-in tested; actual opt-in/delivery unverified | Controlled profile permission grant, actual delivery, click authorization, sign-out/revoke, invalid subscription and physical-device checks. |
| T-05 native Excel | XLSX parsing/structure tested; native visual signoff open | Inspect exact samples in Excel without closing/discarding unrelated work. |
| T-06 archive actor | Local scoped actor tests passed | Company report list, confidentiality ceiling and site/department scope approved before activation. |
| X-05 owner recovery notice | In-app + manual link handover only | Authorized verified owner channel and tested delivery/failure/monitoring. Do not treat handover as verified notification. |
| MFA rollout | Local enrollment/replay/recovery tests; enforcement not activated | CEO/IT enrollment, protected recovery readiness, approved rollout/incident owners and enforcement change. |
| T-02 devices/Safari | Chrome responsive observations only | Actual supported iPhone/Android/browser versions, installation, camera/QR, upload, forms, push and updates. |
| Repository privacy | Public confirmed through read-only GitHub metadata | Owner approval after collaborator/integration/fork/Actions review. |

## Provider setup after company authorization

Use System Administration → Integrations → Cloud Storage. Backend names are
listed in ENVIRONMENT_INVENTORY. Register exact callback
`<approved-origin>/api/v1/cms/cloud-storage/<provider>/callback`; the origin must
match the allowed application origin. Set the encryption master key and version
through the secret manager, not source code. Each provider connection is bound
to the actor/session and consumed state; use the same authorized session through
consent and callback. Test connection before selecting operational storage.

Google: enable Drive API, configure the authorized consent audience and web client,
register redirect URI and request `drive.file` with offline authorization. The
scope is restricted to app-authorized files; do not request broad Drive/mail
scopes. Verify refresh access and a company-owned ESDMS folder using a synthetic
object. [Web-server OAuth](https://developers.google.com/identity/protocols/oauth2/web-server),
[Drive scope guidance](https://developers.google.com/workspace/drive/api/guides/api-specific-auth).

Dropbox: create an authorized company app, set content access deliberately,
register redirect URI and the required file content/metadata/account scopes.
Use code flow with PKCE and offline refresh access. Confirm app-folder/full-account
scope implications with the owner before consent. Validate the provider's content
hash for a synthetic upload and ensure no public sharing link is created.
[Dropbox OAuth guidance](https://docs.dropboxapi.com/dropbox-api/docs/oauth).

OneDrive: register a company Entra web application with the approved tenant and
redirect URI. Use delegated `Files.ReadWrite`, `User.Read`, `offline_access` and
company consent, without mailbox/calendar or tenant-wide application access.
The implemented connection is for backup destinations. It is not the future
employee OneDrive/SharePoint workspace. Validate sequential resumable upload and
checksum by reading the authorized synthetic object back.
[Microsoft upload-session permissions](https://learn.microsoft.com/en-us/graph/api/driveitem-createuploadsession?view=graph-rest-1.0).

For every provider, verify folder ownership/access, actual credentials refresh,
429/temporary failure recovery, disconnect/account-binding safeguards, historical
object availability, complete encrypted backup and an isolated restore. Retention
must preview first and remove only identified application packages. Capture no
refresh/access tokens in screenshots or reports. Keep state labels separate for
implemented, mock-tested, live-verified, production-configured and production-verified.
Official provider guidance above was reviewed on 2026-12-11.

## Native Excel checklist (T-05)

Updated synthetic samples are under `~/ESDMS-review/T-09-phase9.UyeS880B/`:

- `attendance-monthly-register.xlsx`
- `workforce-employee-master.xlsx`
- `leave-balances.xlsx`
- `rotation-balances.xlsx`
- `procurement-purchasing-history.xlsx`
- `procurement-pricing-revisions.xlsx`
- `procurement-previous-price-comparison.xlsx`
- `material_demand-carry-forward-allocations.xlsx`
- `combined-management.xlsx`

The Phase 8 samples remain in `~/ESDMS-review/T-05-phase8-management-archive/`.
Open copies without macros or external-link approval. Inspect each sheet at normal
zoom and Print Preview: branding/title/period, header wrapping, date/number/currency
format, widths, legends, totals, frozen panes, filters, conditional fills, tab names,
combined-sheet navigation, orientation, scaling and page breaks. Verify the
attendance matrix date columns/total codes. Inspect authorized price reports for
financial formatting and the unpriced counterpart for absent financial columns.
Record reviewer, OS, native Excel version, exact filename and issues/signoff.
No native visual verification is claimed by ExcelJS parsing or screenshots of PDFs.
Safe native automation over the user's existing Excel session has not been
established; unrelated open workbooks were not closed or modified.

## Web Push and device checklist

Use a separate controlled profile and synthetic development account. Reuse valid
development-only VAPID configuration at `~/.esdms-pg/dev/web-push-dev.env` without
printing or replacing it. Configure only the isolated dev process. Click the
application's opt-in action and have the authorized tester grant the actual
browser permission prompt; do not preseed/bypass permission state.

Trigger a privacy-safe synthetic event for that user and observe actual provider
receipt and visible notification. Confirm generic lock-screen content, click route,
current record authorization, revoked subscription, expired provider endpoint
cleanup, multiple devices and logout/sign-in as another employee. Confirm no API
responses enter service-worker caches. Record real device/browser versions.
Responsive Chrome frames and a protocol-level mock do not close physical-device
or production delivery gates.

## Repository privacy and secrets

Read-only GitHub metadata on 2026-12-11 reported `ryvostudios/ESDMS` public, default
branch main, not archived. Recommend private visibility for this internal platform
and its security/operational runbooks. First inventory legitimate collaborators,
least-privilege teams, Actions/billing/security-feature changes, Render/GitHub App
access and external references. Existing public forks remain public; privacy does
not retract public copies or remediate an already exposed credential.
[GitHub visibility consequences](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/managing-repository-settings/setting-repository-visibility).

Redacted local history scan flagged four existing synthetic password fixtures in
`employee-linked-scope.test.js`, `workforce-rotation-leave.test.js`,
`create-ceo-user.test.js` and `governance.test.js`; these were previously inspected
as test values. No tracked credential environment/key/dump files were found by
the filename inventory. This does not guarantee that arbitrary sensitive business
content never appeared in old public copies. If a real secret is found, revoke
and replace it through the owner, identify the affected commit/path without
printing its value, and separately approve any history remediation. Do not rewrite
history or change visibility as part of this local audit.


Final post-documentation history scan returned five findings: the four synthetic
fixture entries above plus `generic-api-key` on this document's ordinary provider
verification prose (lines 53–54 in commit `c73bd0c`). That prose lists credential
refresh and temporary-failure checks; it contains no credential value or assignment.
The fifth finding was independently inspected as a false positive. No history
rewrite, scan-rule suppression or discovered-secret exposure was performed.
