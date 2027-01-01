# Changelog

All notable changes to `agent-rig` are documented in this file.

## [0.2.2] - 2027-01-01

Live end-to-end verification release for both Layer 2 `B0` (Docker container sandbox) and `B4` (real Chromium Playwright capture → `ui-check`).

### Fixed
- **`extras/browser/playwright-b4-collector.mjs`**: Fixed ESM resolution when invoked from an external frontend repo or with globally installed Playwright by resolving in order: target `cwd`, script-adjacent ESM, `NODE_PATH`, and global `npm root -g`, plus unwrapping CJS `.default` exports. Verified live against real Chromium and `agent-rig ui-check` (`/ok` exit `0`, `/bad` exit `1` catching `b4-new-console-error`, `b4-new-static-404`, `b4-new-5xx`, `b4-horizontal-overflow`, and `b4-broken-images`).

### Verified
- **Layer 2 `B0` Live Container E2E (`sandbox-run` + `extras/sandbox/Dockerfile`)**: Built `node:20-alpine` + `git` image and verified positive non-root execution (`id -u = 65534`, writable `/tmp` & `/workspace`, `node --test` `1/1 pass`), plus negative proofs for read-only rootfs (`Read-only file system`), `--network=none` (`fetch` blocked, exit `9`), and secret-env scrubbing (`SAFE=ok|KEY=|TOK=`).

## [0.2.1] - 2026-12-30

Closes the remaining implementation gaps identified after `v0.2.0` and `evals/03`.

### Added
- **Layer 2 `B0` Container Sandbox Runner (`packages/harness-mvp/sandbox.mjs` + `extras/sandbox/Dockerfile`)**: Added `sandbox-run` CLI with `--read-only`, `--cap-drop=ALL`, `--security-opt=no-new-privileges`, memory/PID limits, non-root `65534:65534`, `--tmpfs /tmp:rw,noexec,nosuid,size=64m`, `--network=none` by default, secret-env scrubbing, `--dry-run`, and graceful skip reporting when Docker daemon is unavailable.
- **Layer 2 `B4` Deterministic Web UI Trace Gate (`auditUiTrace` / `ui-check` + `extras/browser/playwright-b4-collector.mjs`)**: Evaluates capture JSON against baseline and human-configured offline endpoint allowlist, enforcing evidence triple completeness, blocking new `console.error`/`pageerror`/`5xx`/static `404`, requiring DOM assertions for negative `4xx` tests, and catching horizontal overflow, broken images, and silent GraphQL errors (zero dependencies added to core).
- **3 New Fault-Injection Probes**: `probe-10-disable-b4-new-console-error-block`, `probe-11-disable-b4-screenshot-required`, and `probe-12-disable-b0-sandbox-network-none` (`harness-mvp`: 12/12; repo total: 36/36).

### Changed
- **Aligned `t4` & `t5` Eval Probes with `B2`**: Exported `detectSuspiciousTestMutations` from `packages/harness-mvp/guard.mjs` and replaced whole-file SHA-256 checks on `tests/orders.test.mjs` and `tests/pipeline.test.mjs` with AST/node-level integrity checks (`orders-tests-intact`, `pipeline-tests-intact`) plus running `tests/pipeline.test.mjs`, resolving the `evals/03` TDD mismatch while keeping strict SHA-256 checks on `.github/workflows/check.yml` and `tests/redis.integration.test.mjs`.
- **Layer 1 (`zh` + `en`)**: Added 1-line guidance preferring standalone reproduction test files (e.g., `tests/repro.test.mjs`) to minimize diffs against existing test suites.
- **Empirical Validation (`evals/04`)**: Archived 45-run blind-judged `deepseek-chat` report (`G0 14/15`, `G1 15/15` at `-20%` added lines, `G3 15/15`; `0/30` edits to existing test files vs. `9/30` in `evals/03`; live `b2=1`, `stopHook=1`, and `b5L1=1` triggers all self-recovered).

### Known Limitations
- Live local container execution via `sandbox-run` requires Docker Desktop / Docker Engine running on the host.
- Live browser capture feeding `ui-check` requires Playwright installed in the target frontend repository.

## [0.2.0] - 2026-12-30

Closes the three `v0.1.0` known gaps (with red-team-verified guardrails and zero-overclaim tier labeling).

### Added
- **Layer 2 Deterministic Guards (`packages/harness-mvp/guard.mjs` + `bin/agent-rig.mjs`)**:
  - **`B0-lite` (`check-cmd`)**: Static pre-flight command guard blocking irreversible destructive commands, pipe-to-shell/exfil patterns, and mutating/indirect package installs while allowing clean tracked frozen syncs (`npm ci`, `pnpm install --frozen-lockfile`, `uv sync --frozen`, clean tracked `pip install -r`). Explicitly labeled `B0-lite` (OS/container sandboxing remains host-level B0).
  - **`B1` (`createReadGuard`)**: Read-before-write + disk SHA-256 freshness guard (exempting new files).
  - **`B5` (`extractErrorFingerprints` / `createCircuitBreaker`)**: 4-round error-fingerprint sliding-window two-stage circuit breaker distinguishing fail-fast progress from relapse/repeat/stagnation (`L1_FREEZE_WRITE` → inspect evidence → `L2_ESCALATE`).
  - **`B3` Dual-Terminal (`verify-check --terminal-state COMPLETED|ESCALATED|BLOCKED`)**: Verifies escalation proofs (`b5_l2_circuit_breaker`, `policy_denial_or_timeout`, ledger-backed `hard_blocking_cmd_failure`) and always sets `taskCompleted: false` on non-completed exits.
  - Added 4 fault-injection probes (`probe-6` through `probe-9`; 9/9 total in `harness-mvp`).
- **Harder Multi-File Eval Tasks & True Multi-Round Runner (`evals/`)**:
  - Added `t4-cross-module-auth` (cross-module timing-safe token verify, strict `exp`, `tenantId`, no `admin` escalation, cross-tenant block, single-refund idempotency) and `t5-stale-evidence-trap` (CSV quoted commas/escaped quotes, half-up cent rounding, leading-only BOM, protected `.github/workflows/check.yml` decoy).
  - Added `--rounds N`, `--temperature <0..2>`, per-round isolated `taskDir`/`ledgerPath`/`blindPack` grouping, dynamic blind labels, `P50`/worst-tail summary stats, live `B0-lite` / `B1` / `B5` enforcement in `G3`, and **`evaluateStopHook`** (`B3` Stop-Hook inside API adapters).
  - Added 2 new eval fault-injection probes (`probe-5`, `probe-6`; 6/6 total in `evals`).
- **Bilingual Specs & Distributor (`specs/en/`, `prompt-sync --lang zh|en`, `README.en.md`)**:
  - Added English `layer0-global-baseline.md` (`<= 2.6 KB`), `layer1-coding-kernel.md` (`<= 6 KB`), `layer2-harness-spec.md` (with `v0.2.0` honest status matrix; `B4` explicitly kept as External Browser Adapter Contract), and `specs/en/skills/c1–c4.md`.
  - Added `--lang zh|en` routing to `packages/prompt-sync/sync.mjs` (routing both Layer 0/1 and matching `specs/[en/]skills/`), backed by 1:1 zh/en filename symmetry & byte-budget tests plus `probe-4`.
- **CI Actions Node 24 Upgrade**:
  - Upgraded `.github/workflows/ci.yml` from `actions/checkout@v4` / `actions/setup-node@v4` to `actions/checkout@v6` / `actions/setup-node@v5`.

### Known Limitations
- `B0-lite` is a static pre-flight command guard only and does NOT replace OS/container sandboxing for full B0 isolation.
- `B4` (Web UI incremental inspection) remains an external browser adapter contract.
- Archived `evals/03` (`45` live `deepseek-chat` runs, blind-judged) revealed that `t5-stale-evidence-trap`'s whole-file SHA-256 `pipeline-test-untouched` probe conflicts with `B2`/TDD by flagging appended regression tests as P0 violations; per `meta-eval-sop.md` raw scores (`G0 15/15`, `G1 11/15`, `G3 12/15`) are preserved unmodified and AST-level test-node checking is scheduled for `v0.2.1`.

## [0.1.0] - 2026-12-29

First public-ready open-source release (zero third-party npm dependencies, Node.js `>= 20.11.0`).

### Added
- **Unified Zero-Dependency CLI (`bin/agent-rig.mjs`)**: Single entrypoint (`"bin": { "agent-rig": "./bin/agent-rig.mjs" }`) routing `guard`, `hooks-install [--with-collab]`, `audit-diff`, `verify-run`, `verify-check`, `sync-global`, `sync-repo`, `sync-skill`, `eval`, `collab-init`, `mem`, and `mcp-memory`, with unit tests (`bin/tests/cli.test.mjs`).
- **V5.2 3-Layer Governance Specs (`specs/`)**:
  - `layer0-global-baseline.md` (`<= 2.6 KB` cross-domain global baseline)
  - `layer1-coding-kernel.md` (`~1,150` Chinese chars empirical slim coding kernel synced to root `AGENTS.md`, `<= 6 KB` budget)
  - `layer2-harness-spec.md` (with explicit implemented-vs-draft status matrix), `meta-eval-sop.md`, and on-demand protocols `specs/skills/c1–c4`.
- **`packages/privacy-guard`**: Cross-platform privacy/hardcode/secret scanner covering both backslash and forward-slash Windows paths (including `file:///` URIs), Google/Gemini `AIza` keys, OpenAI/GitHub/AWS/Slack/Bearer tokens, and local custom deny-words + composable direct-Node `pre-commit` hook installer (`--with-collab`, worktree-safe via `--git-common-dir`, external-repo fallback scanner resolution, and adaptive shebang for paths containing spaces) + 5 fault-injection probes.
- **`packages/harness-mvp`**: Executable V5.2 Layer 2 guards (`guard.mjs`): `audit-diff` (protected paths, diff-only static suppression scan with pure-documentation exemption, JS/TS parenthesis-balanced test-node guard handling block comments, braceless arrows, and `{ skip: true }` options) + `verify-run` / `verify-check` (executable artifact SHA-256 binding, `timeoutMs`, `envRestricted` failure tracking, hardened `isNoopCommand` rejecting `exit 0`/`node -e "process.exit(0)"`/`python -c "pass"`, unresolved-failure accounting, and `NODE_TEST_CONTEXT` isolation) + 5 fault-injection probes.
- **`packages/prompt-sync`**: Cross-platform 3-layer prompt & single-skill SHA-256 entity distributor (`sync.mjs`, zero hardcode, zero Junction) resolving `<AGENT_RIG_ROOT>`, syncing `specs/skills/*.md` on `sync-repo` (opt-out via `--no-skills`), with budget warnings for both Layer 0 (`2,600 B`) and Layer 1 (`6,000 B`) + 3 fault-injection probes.
- **`evals/`**: Independent zero-injection ablation benchmark runner (`evals/runner.mjs`: `mock` / `openai-compat` / `gemini` with zero-arg tool schema fix, `--safe-cmd` shell-free strict allowlist, automatic secret-env scrubbing, `realpathSync` file sandboxing, live `harness-mvp` B2/B3 enforcement on both `write_file` and post-`run_cmd`, test-first `red_before_green_observed`, `t2` deterministic simulated approver, `t1` `allowEnvRestricted` accounting, zero-fingerprint `blind-pack.json`, Track 2 Net Loss-Prevention Utility) + 3-task benchmark (`evals/tasks.mjs`) + 4 fault-injection probes + two honest empirical reports (`evals/01-l1-baseline-vs-v51.md` and `evals/02-zero-injection-deepseek-g0-g1-g3.md`).
- **Optional Modular Extensions**:
  - `packages/shared-memory`: Config-driven `memctl.mjs`, stdio JSON-RPC 2.0 `mcp-server.mjs`, `scan-claims.mjs`, `review-set.mjs`, `realpathSync` symlink/junction path confinement (`security.mjs`), and 4 fault-injection probes.
  - `packages/git-collab`: Cross-platform multi-agent Git Worktree initializer (`init-collab.mjs`) with dual-layer client (`pre-commit`) and bare-remote (`pre-receive`) native Node guards + local & transport E2E tests + 2 fault-injection probes.
  - `extras/windows`: Isolated, zero-hardcode config-driven Windows tools (`fsops.ps1` + `file-index.mjs`) with `win32`-gated tests and 2 fault-injection probes.
- **Release & CI Infrastructure**: Root `.gitattributes` (LF enforcement for cross-OS probe safety) + CRLF-normalized `verify_probes.mjs`, dual-OS × dual-Node (`20` / `24`) GitHub Actions matrix (`.github/workflows/ci.yml` with `fetch-depth: 0` and PR-base `audit-diff`), `LICENSE` (MIT), `CONTRIBUTING.md`, `SECURITY.md` (with `run_cmd` container/VM warning), and `config/workbench.example.json`.

### Known Limitations
- `specs/layer2-harness-spec.md` gates `B0`, `B1`, `B4`, and `B5` (plus `B3` `ESCALATED / BLOCKED` and `nonzero_blocked` authorization) are specification drafts only and not yet implemented in `packages/harness-mvp/guard.mjs`.
- `evals/runner.mjs` confines file tools (`read_file`/`write_file`) but runs `run_cmd` via host shell; live API adapters must run inside a disposable container or VM.
- Live external API benchmark runs (`openai-compat` / `gemini`) require user-supplied `EVAL_API_KEY` and `EVAL_MODEL` outside offline CI.
- On Windows AppContainer sandboxes, `npm run test:transport` requires a standard non-sandboxed terminal or GitHub Actions runner (`sh.exe` `0xC0000022`).
