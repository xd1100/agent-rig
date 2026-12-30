#!/usr/bin/env node
/**
 * bin/agent-rig.mjs — Unified zero-dependency CLI entrypoint for agent-rig.
 *
 * Routes subcommands directly to cross-platform packages using built-in Node.js APIs only.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const PKG_JSON = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));

const ROUTES = {
  guard: { script: 'packages/privacy-guard/scan.mjs', passSub: false },
  'hooks-install': { script: 'packages/privacy-guard/install-hooks.mjs', passSub: false },
  'check-cmd': { script: 'packages/harness-mvp/guard.mjs', passSub: true },
  'ui-check': { script: 'packages/harness-mvp/guard.mjs', passSub: true },
  'sandbox-run': { script: 'packages/harness-mvp/sandbox.mjs', passSub: false },
  'audit-diff': { script: 'packages/harness-mvp/guard.mjs', passSub: true },
  'verify-run': { script: 'packages/harness-mvp/guard.mjs', passSub: true },
  'verify-check': { script: 'packages/harness-mvp/guard.mjs', passSub: true },
  'sync-global': { script: 'packages/prompt-sync/sync.mjs', passSub: true },
  'sync-repo': { script: 'packages/prompt-sync/sync.mjs', passSub: true },
  'sync-skill': { script: 'packages/prompt-sync/sync.mjs', passSub: true },
  'collab-init': { script: 'packages/git-collab/init-collab.mjs', passSub: false },
  eval: { script: 'evals/runner.mjs', passSub: false },
  mem: { script: 'packages/shared-memory/memctl.mjs', passSub: false },
  'mcp-memory': { script: 'packages/shared-memory/mcp-server.mjs', passSub: false },
};

const HELP = `agent-rig v${PKG_JSON.version} — Cross-agent empirical engineering rig (Node.js >= 20, zero deps)

Usage:
  agent-rig <command> [args...]

Core Commands:
  guard          Scan files or staged blobs for secrets, hardcoded paths, and deny words
  hooks-install  Install native Node pre-commit hook (--with-collab chains branch/main guards)
  check-cmd      Run Layer 2 B0-lite static command guard (irreversible/install/pipe-to-shell)
  sandbox-run    Run Layer 2 B0 hardened Docker container sandbox (--network=none, read-only root)
  ui-check       Run Layer 2 B4 deterministic Web UI trace gate (triple, 5xx/404, negative 4xx DOM)
  audit-diff     Run Layer 2 B2 diff guard (protected paths, suppressions, test-node AST shield)
  verify-run     Run a verification command and record executable artifact SHA-256 hash
  verify-check   Verify ledger has a fresh non-noop pass and zero unresolved failures
  sync-global    Distribute Layer 0 global baseline across enabled agents (<= 2.6 KB budget)
  sync-repo      Sync Layer 1 coding kernel into target repository AGENTS.md (<= 6 KB budget)
  sync-skill     Copy a single skill entity to enabled agents with SHA-256 verification
  eval           Run isolated zero-injection ablation benchmark (G0 / G1 / G3)

Optional Modular Extensions:
  collab-init    Initialize or harden multi-agent Git Worktree + dual-layer native Node hooks
  mem            Cross-agent shared memory & knowledge base CLI (memctl)
  mcp-memory     Start read-only + inbox-propose stdio JSON-RPC 2.0 MCP server

Options:
  -h, --help     Show this help message
  -v, --version  Show version number
`;

const [cmd, ...rest] = process.argv.slice(2);

if (!cmd || cmd === '-h' || cmd === '--help') {
  process.stdout.write(HELP);
  process.exit(0);
}

if (cmd === '-v' || cmd === '--version') {
  console.log(PKG_JSON.version);
  process.exit(0);
}

const route = ROUTES[cmd];
if (!route) {
  console.error(`[agent-rig] Unknown command: "${cmd}"\nRun "agent-rig --help" for usage.`);
  process.exit(2);
}

const targetScript = path.join(REPO_ROOT, route.script);
const childArgs = route.passSub ? [targetScript, cmd, ...rest] : [targetScript, ...rest];
const res = spawnSync(process.execPath, childArgs, { stdio: 'inherit' });
if (res.error) {
  console.error(`[agent-rig] Failed to execute ${cmd}: ${res.error.message}`);
  process.exit(1);
}
process.exit(res.status === null ? 1 : res.status);
