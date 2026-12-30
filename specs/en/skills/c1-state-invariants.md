# C1 · Complex State & Dual-Layer Invariant Protocol (On-Demand)

- **Trigger**: Money/inventory/order state transitions, multi-step async orchestration, distributed retry/compensation, or concurrent race conditions.
- **Rules**:
  1. **Dual-layer invariants**: Define core invariants and illegal states upfront — enforce in **memory** via types/schemas, and in **persistence/concurrency** via unique constraints/idempotency keys, atomic conditional updates, locks, or outbox transactions (never hide races behind types alone).
  2. **Proportional topology**: For existing bugs, add invariants/guards in place instead of rewriting frameworks. For new orchestration, pick FSM (lifecycle), DAG (dependencies), Saga + idempotency key (long transactions), or rule tables.
  3. **True interleaved verification**: Specify preconditions, illegal-transition rejection, idempotent reentry, and timeout rollback. Verify races with genuine interleaving (`Barrier`, controlled suspension points, stress threads, or real concurrent DB sessions) — never claim concurrency safety from serial mocks.
