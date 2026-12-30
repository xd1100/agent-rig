# Contributing to `agent-rig`

Thank you for your interest in contributing to `agent-rig`. This repository practices the same empirical engineering discipline it advocates in [AGENTS.md](./AGENTS.md).

## Architectural Boundaries

1. **Zero third-party npm dependencies** — Core packages under `packages/` and `evals/` must run on stock Node.js `>= 20` using built-in modules only.
2. **Route C separation** — Everything under `packages/`, `specs/`, `templates/`, and `evals/` must remain cross-platform (Linux, macOS, Windows). Windows-only utilities belong strictly under `extras/windows/` and must gate platform-specific tests via `process.platform === 'win32'`.
3. **Zero hardcodes & zero personal data** — Never commit real usernames, personal drive paths, API keys, private emails, or personal machine assumptions. Put local machine overrides in `*.local.json` (gitignored).

## Local Development Workflow

```bash
# 1. Install the native Node pre-commit privacy & hardcode hook
npm run hooks:install

# 2. Run the full local verification suite (privacy scan + unit tests + fault probes + eval smoke)
npm run verify

# 3. Run full Git bare-remote push/fetch E2E tests (run in a standard terminal)
npm run test:transport

# 4. Run the Layer 2 diff guard on your working tree
npm run harness:audit
```

## Non-Negotiable Quality Gates

Every new package, guard, or benchmark task must ship with:
1. **Behavioral unit/integration tests** (`tests/*.test.mjs`) using `node:test`.
2. **Anti-tautology fault-injection probes** (`tests/verify_probes.mjs`) that intentionally break a real invariant and prove the test suite catches it (`CAUGHT=true`).
3. **Honest verification disclosure** in your PR description using the four states (`通过 / 失败 / 未执行 / 无法验证` or `PASS / FAIL / NOT_RUN / UNVERIFIABLE`).

## Proposing Prompt / Spec Changes

Before adding any rule to `specs/layer0-global-baseline.md` (budget `<= 2.6 KB`) or `specs/layer1-coding-kernel.md` (target `~1,150` Chinese chars / `<= 1,500` tokens):
- Check if the rule can be enforced deterministically in `packages/harness-mvp/` or CI instead (Layer 2 beats prose).
- Otherwise, justify the addition with an ablation run using `evals/runner.mjs` following `specs/meta-eval-sop.md` (including Track 2 decoy + benign-twin net utility).
