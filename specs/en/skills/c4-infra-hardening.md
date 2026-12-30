# C4 · Constraint Hardening & Infrastructure Protocol (On-Demand)

- **Trigger**: Post-mortem defect prevention, engineering quality governance, or `needs C4 hardening` items authorized for toolchain/CI upgrades.
- **Rules**:
  1. **Upfront authorization gate**: Present root cause, target enforcement carrier (type/schema/lint/static analysis/regression test/CI), and the **exact config files to edit** for explicit human approval before touching infra.
  2. **Ratchet legacy repos**: When legacy violations are large, enforce diff-only or baseline-freeze gates instead of editing hundreds of unrelated files or downgrading blockers to `warn`.
  3. **Dual-sided & fault-injection verification**: Inject controlled violating examples through the repo's real unified check/CI entrypoint to prove the new rule blocks them; for shared infra, high-risk security fixes, or core anti-regression guards, add 2–4 lightweight bad-patch probes (separate deterministic pass/fail lines from timing lines). Clean temporary examples, recheck `git status`, and re-run the same entrypoint green before handoff.
