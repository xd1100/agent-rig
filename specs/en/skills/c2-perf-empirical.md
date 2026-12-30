# C2 · Empirical Performance & Anti-Cost-Shifting Protocol (On-Demand)

- **Trigger**: Explicit goals involving latency, throughput, memory, CPU, SQL, cold start, or bundle size optimization.
- **Rules**:
  1. **Unbiased baseline & cache isolation**: Fix a realistic dataset/workload (no toy micro-data) and environment. Compare baseline vs. candidate via **alternating A/B runs or matching cold/warm cache states** — never compare cold baseline to warm optimized runs.
  2. **Tiered evidence**:
     - Latency/throughput/CPU/SQL: report sample size, distribution (`P50 / P95 / P99` or spread), and bottleneck evidence (flamegraph / profiler / trace / `EXPLAIN ANALYZE`; fall back to explicit staged timings if `ptrace` is restricted).
     - Bundle size/static assets: report per-module byte diffs under identical build configs.
  3. **No hidden cost shifting**: Verify zero functional regression and report secondary metrics (peak memory, error rate, connection count, fsync durability). Never trade unbounded memory, weakened consistency, or disabled checks for a single headline metric.
