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

## Phase 9.1 isolated production-mode measurements (2026-12-12)

**Setup.** The API ran as a **separate process** (`node src/server.js`,
`NODE_ENV=production`) using the restricted `esdms_runtime` role over
**verified TLS** (a throwaway CA on the isolated test cluster, reverted
afterwards), bound to loopback only. Load came over HTTP from the test
process, so harness memory is excluded. The child reported its own memory
and pool counts every 50 ms (`test/perf/memory-probe.mjs`).

- **Data:** 2,000 employees, 120,000 attendance rows, 300,150 notifications,
  3,000 Gate Passes, 2,000 confirmed rotation enrollments.
- **Machine:** Apple arm64, 8 cores.

Command (from `backend/`, the CA only needed for production-mode TLS):

```
PERF_DB_CA=<ca.pem> PERF_EXTERNAL_API=1 PERF_EMPLOYEES=2000 [PERF_API_LIMITS=1,3] [PERF_API_HEAP_MB=<n>] \
  npm test -- test/perf/synthetic-load.perf.js
PERF_DB_CA=<ca.pem> PERF_EXTERNAL_WORKER=1 PERF_EMPLOYEES=2000 npm test -- test/perf/synthetic-load.perf.js
```

**Workload per run.**
1. Idle.
2. Ordinary traffic: 8 parallel clients × 5 rounds over `/auth/me`,
   unread count, two dashboards, `/actions`, `/actions/summary`, the
   employee directory and the 2,000-row attendance sheet (320 requests).
3. Four users at once: a combined five-report workbook, then the same as a
   ZIP, then four module exports (employee master, monthly register, leave
   requests, annual attendance summary). Ordinary traffic continues in the
   background throughout.
4. Rotation reconciliation of 2,000 enrollments through the signed job
   trigger.
5. 10 s idle.

**Peak RSS / peak heap used, MB** (macOS RSS; see the caveat below):

| Phase | Limit 1 | Limit 3 | Limit 1, heap cap 384 | Limit 3, heap cap 384 | Limit 1, heap cap 256 |
|---|---|---|---|---|---|
| Idle | 155 / 55 | 113 / 55 | 155 / 49 | 248 / 49 | 145 / 62 |
| Ordinary traffic | 408 / 221 | 395 / 231 | 343 / 148 | 337 / 148 | 334 / 135 |
| Combined workbooks | 479 / 274 | 745 / 531 | 405 / 157 | 544 / 287 | 402 / 156 |
| ZIP exports | 578 / 294 | 831 / 542 | 495 / 184 | 548 / 243 | 414 / 148 |
| Module exports | 601 / 311 | 822 / 532 | 501 / 208 | 564 / 176 | 403 / 126 |
| Rotation reconciliation | 591 / 338 | 755 / 422 | 481 / 191 | 520 / 154 | 386 / 101 |
| After 10 s idle (RSS / heap) | 384 / 328 | 593 / 247 | 241 / 73 | 393 / 65 | 374 / 93 |
| Peak heap total + external | 436 | 670 | 338 | 435 | 288 |

**Exports and rejections.**
- **Limit 1:** one export at a time, about 1.7 s each; 9 of 12 export
  requests got an immediate 429.
- **Limit 3:** three at a time, 3.2–3.7 s each; 3 of 12 rejected.
- **Coverage:** every data-bearing export path takes a slot, including the
  module endpoints (A-2). The import templates are static header-only files.
  The CEO-only backup download streams from disk.

**Latency (8 parallel clients, p50 / p95 ms).**
- **Fast:** `/auth/me` 15 / 40; unread count 15–21 / 40–49; dashboard
  16–21 / 34–61.
- **Moderate:** employee directory 65–73 / 98–161; attendance sheet
  (2,000 rows) 76–89 / 112–147.
- **Slow:** `/actions/summary` 437–469 / 518–621; **`/actions` 692–782 /
  771–951**, the slowest endpoint.
- **During exports:** ordinary requests had p95 0.4–0.9 s, and up to 2.1 s
  at limit 3.

**Database connections.** The pool reached its maximum of 10 in every run.
Up to 42–77 requests waited during the ordinary burst and up to 18 during
exports. None timed out at the default 5 s; queueing is the main source of
the p95 above.

**Rotation reconciliation (2,000 enrolled).** First run 4.9–5.4 s (4,000
lots created); idempotent re-run 2.4 s (0 created).

**Backup worker (separate production-mode process).**
- **Run:** a full backup in 6 s; 70 MB encrypted (30 MB database dump plus
  40 MiB from 20 synthetic files, none missing).
- **Memory:** worker peak RSS 273 MB (heap 44 MB, heap total + external
  170 MB); `pg_dump` child peak 28 MB.
- **Disk and connections:** temporary disk peak 115 MB (about 1.6× the
  package); one database connection.

**Caveats.**
- **macOS RSS:** macOS compresses idle pages out of RSS (RSS fell below the
  live heap after idling), so peak RSS during activity and heap total +
  external are the figures to compare against a Linux container limit.
- **No real memory limit:** the heap cap (`--max-old-space-size`) only
  stands in for a container limit; it bounds V8, not total RSS, and no
  cgroup limit was available locally.
- **Not production:** these are not production-hardware measurements.

**Conclusions.**
- **Limit 3:** needs about 850 MB uncapped and about 565 MB even with a
  384 MB heap cap. **512 MiB is not sufficient.**
- **Limit 1 with a 256 MB heap cap:** peaked at 414 MB RSS (288 MB heap +
  external), about 100 MB (19 %) under 512 MiB. A 512 MiB API instance is
  **plausible only with `REPORT_EXPORT_CONCURRENCY=1` and
  `NODE_OPTIONS=--max-old-space-size=256`**, and it must be confirmed on the
  actual platform before it is relied on.
- **Recommended production setting (measured):** a 1 GiB API instance with
  `REPORT_EXPORT_CONCURRENCY=3`, `NODE_OPTIONS=--max-old-space-size=384` and
  `DATABASE_POOL_MAX=10`. It peaked at 564 MB RSS, leaving about 45 %
  headroom.
- **Backup worker:** run separately with at least 512 MiB of memory and
  temporary disk of at least 2× the expected package size.
