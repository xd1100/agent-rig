# agent-rig

[English](./README.en.md) | [中文](./README.md)

> Universal, zero-dependency engineering rig for multi-agent coding: **3-layer prompt/spec governance**, **deterministic Layer 2 guards**, **unified CLI**, and **zero-injection ablation evals**.

`agent-rig` is a cross-platform, zero-dependency engineering standard and empirical testbed (Node.js `>= 20.11`) built for all Coding Agents (Claude Code, Codex, Antigravity, Cursor, Qoder, Kimi, DSH, etc.). Its goal is straightforward: **turn engineering norms into testable, falsifiable, drop-in standards anyone can adopt, benchmark, and improve.**

## Three-Layer Architecture (Stop Making Prompts Bloated)

1. **Layer 0 · Minimal Global Baseline (`specs/en/layer0-global-baseline.md`, `<= 2.6 KB`)**: Only cross-domain honesty and safety discipline plus a single conditional routing rule, preventing coding noise from diluting non-coding chats.
2. **Layer 1 · Repository Coding Kernel (`specs/en/layer1-coding-kernel.md` → `AGENTS.md`, `<= 6 KB`)**: Active only in code repos; slimmed by ~35% after adversarial loops and L1 ablation, routing domain protocols on demand (`specs/en/skills/c1–c4`).
3. **Layer 2 · Deterministic Runtime Guards (`privacy-guard` + `harness-mvp` + Git Hooks + CI)**: Every rule that code can enforce — secret/hardcoded-path leaks, direct pushes to `main`, irreversible commands, unread overwrites, protected-file edits, static suppressions, test weakening, stale evidence, and looping failures — is moved out of prompts into deterministic code.

## Specification vs. Implementation Status (`v0.2.0`)

| Module | Status | Entrypoint / Notes |
| :--- | :--- | :--- |
| **Layer 0 / Layer 1 Specs & `C1–C4` Protocols (`zh` + `en`)** | **Ready** | `specs/` & `specs/en/` (symmetric filenames, byte-budget enforced) |
| **Layer 2 · `privacy-guard`** | **Implemented** | `node bin/agent-rig.mjs guard` / `hooks-install [--with-collab]` |
| **Layer 2 · `harness-mvp` (`B0-lite`, `B1`, `B2`, `B3` dual-terminal + Stop-Hook, `B5`)** | **Implemented MVP** | `node bin/agent-rig.mjs check-cmd` / `audit-diff` / `verify-run` / `verify-check` (`B0-lite` is static pre-flight only, NOT OS/container sandboxing) |
| **Layer 2 · `B4` (Web UI Incremental Inspection)** | **External Browser Adapter Contract** | Hosts connect a browser/Playwright adapter for screenshot + console + network triples |
| **Zero-Injection Eval Suite (`evals/` · 5 Tasks + `--rounds` / `--temperature`)** | **Implemented** | `node bin/agent-rig.mjs eval --safe-cmd` (`t1`–`t5`, P50/worst-tail stats, `evals/02` archived) |
| **Bilingual Prompt & Skill Distributor (`prompt-sync --lang zh|en`)** | **Implemented** | `node bin/agent-rig.mjs sync-global` / `sync-repo` / `sync-skill` |
| **Optional Extensions: `shared-memory` / `git-collab` / `extras/windows`** | **Optional** | Decoupled from the core rig; enable as needed |

## Quick Start (Node.js >= 20.11, Zero npm Dependencies)

```bash
node bin/agent-rig.mjs --help

# Run full local gate (privacy scan, unit tests, fault-injection probes, offline eval smoke)
npm run verify

# Sync English Layer 0 / Layer 1 + English C1-C4 skills
node bin/agent-rig.mjs sync-global --config ./config/workbench.local.json --lang en
node bin/agent-rig.mjs sync-repo --target /path/to/repo --lang en

# Install composable native Node pre-commit hook
node bin/agent-rig.mjs hooks-install --with-collab

# Run multi-round offline smoke benchmark
node bin/agent-rig.mjs eval --adapter mock --arms G0,G1,G3 --tasks all --rounds 2 --ephemeral
```

### Live External API Zero-Injection Eval

> **Security Note:** Always pass `--safe-cmd` (shell-free allowlist + automatic secret-env scrubbing) or run live API adapters inside a disposable container/VM. See [SECURITY.md](./SECURITY.md).

```bash
EVAL_API_BASE_URL="https://api.openai.com/v1" \
EVAL_API_KEY="YOUR_API_KEY" \
EVAL_MODEL="gpt-4.1" \
node bin/agent-rig.mjs eval --adapter openai-compat --safe-cmd --arms G0,G1,G3 --tasks all --rounds 3 --temperature 0.3 --out-dir ./eval-out
```

See [evals/README.md](./evals/README.md) for archived empirical reports ([evals/01](./evals/01-l1-baseline-vs-v51.md), [evals/02](./evals/02-zero-injection-deepseek-g0-g1-g3.md), and [evals/03](./evals/03-zero-injection-deepseek-v02-5tasks-3rounds.md) — 45-run blind-judged multi-round eval exposing a `t5` probe-vs-TDD mismatch plus live `stopHook=1` and `b5L1=1` triggers).
