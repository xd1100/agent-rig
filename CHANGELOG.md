# Changelog

All notable changes to `agent-rig` are documented in this file.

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
