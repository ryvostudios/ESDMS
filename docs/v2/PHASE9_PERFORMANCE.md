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

Remaining measurements include login, attendance write/finalization latency,
query counts/execution plans, broader contention workloads, backup with larger
private-file volume and production-equivalent hardware. Concurrency regression
results must be reconciled separately from throughput observations.
