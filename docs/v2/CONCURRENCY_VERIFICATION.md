# Concurrency and retry verification

This is a correctness matrix, not a sustained-throughput certification. The
complete guarded backend regression executes the named suites serially; individual
cases deliberately issue concurrent requests or coordinate transactions.

| Operation | Serialization / idempotency | Regression source |
|---|---|---|
| Attendance drafts | Session revision and transactional current-state check; competing saves have one winner | `attendance.test.js` |
| Attendance finalization | Frozen finalized session; repeat returns without new events | `attendance.test.js`, 2,000-person workflow benchmark |
| Correction/amendment | Locked current revision, authorized reviewer, append-only event | `attendance.test.js`, `attendance.test.js` |
| Leave decisions and balance | Locked request and per-employee/module advisory ledger lock; approve revalidates available dated lots | `leave-requests.test.js` |
| Cancellation/amendment | Replacement allocations release/reserve exactly once; already consumed days remain accounted | `entitlement-lifecycle.test.js` |
| Rotation accrual | Locked consumer cursor, employee ledger lock, unique source key and exact microsecond paging | `rotation-entitlements.test.js` |
| Rotation policy change | Version history and forward dates; earned lot dates remain unchanged | `rotation-entitlements.test.js`, `entitlement-lifecycle.test.js` |
| Gate Pass decisions | Locked lifecycle state and immutable issuance | `gate-pass-lifecycle-integrity.test.js` |
| Pricing submission | Current version lock and single transition; edits cannot land after submission | `procurement-pricing.test.js` |
| IPO/purchase | Unique numbering, operation binding and locked quantities | `ipo-purchasing.test.js`, `purchase-reversal.test.js` |
| Purchasing close/document | Consistent transaction locks prevent final-confirmation deadlock | `procurement-documents.test.js` |
| Receiving | Locked remaining quantities, operation/payload binding, exact retries | `receiving.test.js`, `receiving-operation-binding.test.js` |
| Module transition | Plan/apply rechecks current configuration and in-progress records; explicit coherent batch | `module-lifecycle.test.js` |
| Notifications | Unique idempotency keys, claimed queue rows, unavailable module waits | `attendance.test.js`, `recipient-resolver.test.js`, `module-lifecycle.test.js` |
| Reports | Three process slots, per-actor admission, release in finally including initial INSERT failure | `report-center.test.js`, optional memory diagnostic |
| Scheduler/backup | Single due-slot claim, durable retries, leased worker ownership | `backup.test.js`, `scheduler-cli.test.js` |
| Recovery retention | Complete-data predicate, verified destination and previous-point preservation | `backup.test.js` |
| MFA/recovery | Row locks, one-use codes/tokens, enabled-factor conditional upsert, current protected role | `privileged-security.test.js`, `phase2-followup.test.js` |

The 2,000-person draft benchmark saved two sequential batches at 185/164 ms,
finalized in 241 ms and retried in 4 ms with exactly 2,000 events. Three admitted
concurrent combined exports completed in 2.554 s while a fourth received 429.
These local bounded observations do not establish fairness or multi-process
admission limits. No distributed concurrency service was introduced.

Interrupted worker/retry and missing-object cases preserve earlier verified
recovery points. The expanded restore separately verifies records, DENY/scopes,
files and external side-effect neutralization; see PHASE9_RECOVERY.md. External
provider outages and company-scale recovery time still need the approved live
environment. Never use production records to reproduce these tests.
