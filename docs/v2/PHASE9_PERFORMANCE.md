# Independent Phase 9 benchmark checkpoint

Measured on the local Apple arm64 development computer, 8 CPU cores and 16 GiB
memory, with PostgreSQL 17 in the guarded isolated test cluster. Synthetic
harness runs were sequential at 100, 500 and 2,000 employees. They do not establish
production performance. Private raw logs reside under
`/var/folders/qp/572t6s_90bs96q3h_p1mxl1h0000gn/T/esdms-phase9-perf.zmfFto8v6Y`.

| Employees | Attendance rows | Outbox rows | Action Center median | Overview median | Monthly XLSX | Five-report ZIP |
|---|---:|---:|---:|---:|---:|---:|
| 100 | 6,000 | 15,150 | 48 ms | 55 ms | 0.17 s | 0.18 s |
| 500 | 30,000 | 75,150 | 108 ms | 138 ms | 0.47 s | 0.51 s |
| 2,000 | 120,000 | 300,150 | 404 ms | 495 ms | 1.56 s | 1.80 s |

At 2,000 employees the annual attendance workbook took 0.51 s (137 KB),
employee master 0.13 s (86 KB), monthly attendance 1.56 s (247 KB), combined
five-report workbook 1.75 s (417 KB), ZIP 1.80 s (157 KB). Observed process RSS
was 631 MB for combined generation and 573 MB for ZIP. Heap deltas include
collection noise and are not treated as allocated-memory measurements.

All observed endpoint responses were HTTP 200 and both harness tests passed at
each size. The earlier historical 1.4 s ZIP is not reused as current evidence.
No new index or cache was introduced without a demonstrated query bottleneck.
Worker sizing needs headroom above observed RSS. These results do not justify
claiming suitability for a 512 MB worker.

Login and attendance workflow timings and the larger-file backup diagnostic
are recorded below. Aggregate query counts, broader sustained contention and
production-equivalent hardware remain limits; regression races are not load SLAs.

## Memory follow-up

Reproducible diagnostic command from `backend/`:

```sh
NODE_OPTIONS=--expose-gc PERF_MEMORY=1 PERF_EMPLOYEES=2000 npm test -- test/perf/synthetic-load.perf.js
NODE_OPTIONS=--expose-gc npm test -- test/perf/backup-memory.perf.js
```

The export harness uses the guarded disposable database, 2,000 employees,
120,000 attendance facts, 300,150 notifications, 3,000 Gate Passes and synthetic
leave requests. Its earlier HTTP measurements run the API and HTTP client in
one process, sequentially after endpoint tests. The historical 631 MB RSS is
therefore a warm, mixed-workload observation, not an isolated workbook's live
heap requirement. The new diagnostic calls the actual export service directly,
collects before each measurement, samples every 25 ms, releases output buffers
and samples after two explicit collections and a one-second idle interval.
Forced GC is a diagnostic only; no production GC hook or cache was added.

| Operation | Time | Baseline RSS | Sampled peak RSS | Completion RSS | After idle/GC RSS | Heap used before / after idle |
|---|---:|---:|---:|---:|---:|---:|
| One combined workbook | 1.133 s | 344 MB | 396 MB | 396 MB | 349 MB | 52 / 52 MB |
| Four actors, three admitted | 2.554 s | 349 MB | 630 MB | 633 MB | 482 MB | 52 / 48 MB |
| One repeat after concurrency | 1.292 s | 482 MB | 501 MB | 505 MB | 460 MB | 48 / 48 MB |

The concurrent run returned three successful workbooks and one 429, matching
the existing three-per-process admission limit. A later export succeeded.
Array-buffer memory returned to 2 MB and external memory to 6 MB. Heap retention
was not demonstrated in this bounded run. RSS remained elevated after collection;
V8/native allocator reservation and collection timing must be distinguished from
live object retention. The sampler is approximate and may miss brief peaks.

The follow-up sequential five-report HTTP workbook/ZIP took 1.83/1.82 seconds,
417/157 KB respectively. Their RSS readings were 384/379 MB with diagnostic GC,
which explains why the previous uncollected RSS cannot be treated as a fixed
minimum allocation. Three concurrent reports still exceeded 512 MB.

The backup harness stored twenty unique 2 MiB synthetic binary objects (40 MiB),
then generated and verified a full encrypted package. It is a storage-I/O test,
not a file-upload validation bypass. Generation/verification took 485 ms and
produced 42,530,822 encrypted bytes. Baseline RSS was 275 MB, sampled peak 339 MB
at encryption, post-GC RSS 338 MB. Heap used fell from 46 to 42 MB and external
memory from a sampled 72 MB to 6 MB. PostgreSQL child-process memory is excluded.
The fixtures and plaintext/encrypted temporary artifacts are removed afterward.

## Hosting implications

A 512 MB instance is not supported by the observed concurrent export workload.
For the current three-export process limit, budget at least 1 GiB for this
measured workload and additional headroom for simultaneous API activity; a
2 GiB evaluation target is prudent until production-equivalent load establishes
a lower bound. This is a sizing recommendation, not an infrastructure purchase
or performance guarantee. Larger reports up to configured row/byte limits were
not established safe merely by this 2,000-employee sample.

The backup worker needs a separate resource budget including Node RSS, pg_dump,
provider requests and temporary disk. Do not place it beside the API inside an
unmeasured 512 MB shared limit. Temporary space must hold dump, file bundle,
encrypted parts and provider verification copies with safety margin. Scheduling
an HTTP tick consumes little memory but does not provide backup-worker capacity.
No queue, distributed cache or new hosting service was introduced.

A genuine export availability defect was found while reviewing admission: a
failed initial history insert could leak the user's in-process slot. The insert
now executes inside the cleanup try/finally; regression injects the failure and
proves a subsequent export succeeds. This fix addresses demonstrated retention
of admission state, rather than assuming the RSS readings imply a memory leak.


## Attendance workflow and event cursor remediation

The first optional workflow run was interrupted after failing to terminate in
rotation accrual. PostgreSQL stores event timestamps at microsecond precision;
JavaScript Date truncation replayed a full page at the same timestamp. The feed
now supplies a textual exact timestamp used for paging and durable cursor writes.
A regression appends 2,001 same-timestamp synthetic revisions, verifies pages do
not repeat and the persisted cursor retains microseconds. No event, entitlement
or migration was removed. The interrupted run is a failed diagnostic, not a pass.

Reproduction from `backend/`, separate from the full suite:

```sh
NODE_OPTIONS=--expose-gc PERF_WORKFLOWS=1 PERF_EMPLOYEES=2000 npm test -- test/perf/synthetic-load.perf.js
```

The fixed run passed 3/3 in 32.15 s on Node 26.7.0, macOS arm64, PostgreSQL 17.
Dataset: 2,000 employees, 120,000 historical attendance facts, 2,000 leave
requests, 3,000 Gate Passes, 300,150 notifications and 89,718 read markers.
Read-marker generation is randomized, so repeat counts vary. These are single
workflow samples, not percentile measurements. HTTP statuses were all 200.

| Operation | Milliseconds |
|---|---:|
| Password sign-in | 46 |
| Session verification | 3 |
| Employee directory first page | 19 |
| Attendance roster, 2,000 rows | 34 |
| Draft batch 1 / batch 2, 1,000 rows each | 185 / 164 |
| Finalize 2,000 records | 241 |
| Identical finalization retry | 4 |
| Leave review queue | 14 |
| Workforce calendar, one day | 39 |
| Rotation event scan, no configured employees | 16 |

Finalization and retry retained exactly 2,000 unique FINALIZED events. Accrual
processed zero enrolled employees, so 16 ms is feed scanning evidence, not a
2,000-enrollment accounting benchmark. Enrolled accounting and disabled/re-enable
invariants are covered by functional regressions, not extrapolated timings.
This run generated combined/ZIP workbooks in 1.47/1.63 s at 356/385 MB RSS.

The write test also exposed the screen's single-request 1,000-row ceiling. The
screen now checkpoints batches with the acknowledged revision, disables edits
while saving and retains remaining edits on partial failure. A 1,001-row screen
regression and helper tests cover partial failure and retry. The backend's
1,000-entry validation and optimistic concurrency constraints were preserved.
Raw log: `/tmp/esdms-phase9-workflow-perf-fixed.log` (local, ephemeral).


## Confirmed-enrollment rotation benchmark

A further optional run uses `PERF_ROTATION_EMPLOYEES=2000` with the workflow
command above. It creates one explicitly synthetic 26:4 completed-cycle policy,
2,000 confirmed zero-opening enrollments and reuses the 60-day attendance facts.
No company policy is inferred or activated outside the disposable test database.
The complete run passed 3/3 in 41.47 s. Seeded read markers: 89,970.

| Operation | Actual result |
|---|---|
| Reconcile 2,000 confirmed enrollments | 5,577 ms; 2,000 processed, 4,000 lots created, zero pending/reversed/flagged |
| Overlap retry of the same attendance feed | 2,763 ms; 2,000 processed, zero created/reversed/flagged |
| Finalize 2,000 attendance records | 267 ms |
| Identical finalization retry | 4 ms, event count unchanged |
| Two 1,000-row draft batches | 195 / 178 ms |
| Combined / ZIP | 1.46 / 1.51 s; RSS 399 / 403 MB |

This extends the feed-only measurement; it does not replace or relabel that
16 ms sample. The ledger remains authoritative and no competing accrual engine
was introduced. Raw log: `/tmp/esdms-phase9-enrolled-perf.log`.


## Acceptance review follow-up (2026-12-12)

Every API export (Report Center and module endpoints) now shares one
admission bound, configurable with `REPORT_EXPORT_CONCURRENCY` (1–3, default
3). Re-measured at 2,000 employees: limit 3 peaked at 728 MB RSS in the
harness, limit 1 at 465 MB; an idle API process is 180 MB. Sizing guidance
is in PHASE9_ACCEPTANCE_REVIEW.md.
