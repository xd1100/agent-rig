#!/usr/bin/env node
/**
 * harness-mvp/sandbox.mjs — Hardened Docker container sandbox runner for Layer 2 B0.
 *
 * Isolates arbitrary command execution with read-only rootfs, dropped Linux capabilities,
 * no-new-privileges, memory/PID caps, non-root user, writable /tmp HOME/npm cache,
 * secret-env scrubbing, strict flag validation, and `--network=none` by default.
 *
 * Usage:
 *   sandbox-run --cmd "<command>" [--root <dir>] [--image node:20-alpine] [--allow-network] [--dry-run] [--json]
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const SECRET_ENV_RE = /(?:KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL|AUTH)/i;
const IMAGE_REF_RE = /^[A-Za-z0-9][A-Za-z0-9._/:@-]{0,255}$/;
const MEMORY_RE = /^[1-9]\d*[bkmg]$/i;
const NON_ROOT_USER_RE = /^[1-9]\d*:\d+$/;

export function buildDockerSandboxArgs({
  workDir = process.cwd(),
  cmd,
  image = 'node:20-alpine',
  memory = '512m',
  pidsLimit = 256,
  allowNetwork = false,
  user = '65534:65534',
  extraEnv = {},
} = {}) {
  const trimmedCmd = String(cmd || '').trim();
  if (!trimmedCmd) {
    throw new Error('sandbox-run requires a non-empty --cmd');
  }
  const imageStr = String(image || '').trim();
  if (!IMAGE_REF_RE.test(imageStr) || imageStr.startsWith('-')) {
    throw new Error(`Invalid Docker image reference: "${image}"`);
  }
  const memStr = String(memory || '').trim();
  if (!MEMORY_RE.test(memStr)) {
    throw new Error(`Invalid --memory limit "${memory}" (expected positive <N>[b|k|m|g])`);
  }
  if (!Number.isInteger(pidsLimit) || pidsLimit <= 0) {
    throw new Error(`Invalid --pids-limit "${pidsLimit}" (expected positive integer)`);
  }
  const userStr = String(user || '').trim();
  if (!NON_ROOT_USER_RE.test(userStr)) {
    throw new Error(`Invalid --user "${user}" (expected non-root <uid>:<gid> with uid > 0)`);
  }

  const absWork = path.resolve(workDir);
  if (!fs.existsSync(absWork)) {
    throw new Error(`Sandbox workDir does not exist: ${absWork}`);
  }
  const workReal = fs.realpathSync(absWork);
  if (!fs.statSync(workReal).isDirectory()) {
    throw new Error(`Sandbox workDir is not a directory: ${workReal}`);
  }

  const args = [
    'run',
    '--rm',
    '--init',
    '--read-only',
    '--cap-drop=ALL',
    '--security-opt=no-new-privileges',
    '--pids-limit',
    String(pidsLimit),
    '--memory',
    memStr,
    '--user',
    userStr,
    '--tmpfs',
    '/tmp:rw,noexec,nosuid,size=64m',
    '-e',
    'HOME=/tmp',
    '-e',
    'npm_config_cache=/tmp/.npm',
  ];

  if (!allowNetwork) {
    args.push('--network=none');
  }

  args.push('-v', `${workReal}:/workspace:rw`, '-w', '/workspace');

  for (const [k, v] of Object.entries(extraEnv || {})) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(k)) continue;
    if (k === 'HOME' || k === 'npm_config_cache') continue;
    if (SECRET_ENV_RE.test(k)) continue;
    args.push('-e', `${k}=${String(v)}`);
  }

  args.push(imageStr, 'sh', '-lc', trimmedCmd);
  return args;
}

export function isDockerAvailable() {
  try {
    const r = spawnSync('docker', ['info', '--format', '{{.ServerVersion}}'], {
      encoding: 'utf8',
      timeout: 5000,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return r.status === 0 && Boolean(String(r.stdout || '').trim());
  } catch {
    return false;
  }
}

export function runInDockerSandbox(opts = {}) {
  const args = buildDockerSandboxArgs(opts);
  if (opts.dryRun) {
    return {
      tier: 'B0',
      ok: true,
      dryRun: true,
      skipped: false,
      command: opts.cmd,
      args,
    };
  }
  if (!isDockerAvailable()) {
    return {
      tier: 'B0',
      ok: false,
      dryRun: false,
      skipped: true,
      reason: 'Docker daemon unavailable',
      command: opts.cmd,
      args,
    };
  }
  const r = spawnSync('docker', args, {
    encoding: 'utf8',
    timeout: opts.timeoutMs || 60000,
    maxBuffer: 16 * 1024 * 1024,
  });
  const timedOut = Boolean(r.error && r.error.code === 'ETIMEDOUT');
  const exitCode = r.status === null ? 1 : r.status;
  return {
    tier: 'B0',
    ok: exitCode === 0 && !timedOut,
    dryRun: false,
    skipped: false,
    timedOut,
    error: r.error ? r.error.message : null,
    exitCode,
    stdout: r.stdout || '',
    stderr: r.stderr || '',
    args,
  };
}

function parseCli(argv) {
  const opts = {
    workDir: process.cwd(),
    cmd: '',
    image: 'node:20-alpine',
    memory: '512m',
    pidsLimit: 256,
    user: '65534:65534',
    allowNetwork: false,
    dryRun: false,
    timeoutMs: 60000,
    json: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--root') opts.workDir = argv[++i] || process.cwd();
    else if (a === '--cmd') opts.cmd = argv[++i] || '';
    else if (a === '--image') opts.image = argv[++i] || '';
    else if (a === '--memory') opts.memory = argv[++i] || '';
    else if (a === '--pids-limit') opts.pidsLimit = Number(argv[++i]);
    else if (a === '--user') opts.user = argv[++i] || '';
    else if (a === '--timeout') opts.timeoutMs = Number(argv[++i]) || 60000;
    else if (a === '--allow-network') opts.allowNetwork = true;
    else if (a === '--dry-run') opts.dryRun = true;
    else if (a === '--json') opts.json = true;
  }
  return opts;
}

const isCli = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename);
if (isCli) {
  try {
    const opts = parseCli(process.argv.slice(2));
    const res = runInDockerSandbox(opts);
    if (opts.json) {
      console.log(JSON.stringify(res, null, 2));
    } else if (res.dryRun) {
      console.log(`[harness-mvp] sandbox-run (B0 dry-run): docker ${res.args.join(' ')}`);
    } else if (res.skipped) {
      console.error(`[harness-mvp] sandbox-run (B0) SKIPPED: ${res.reason}`);
    } else {
      if (res.stdout) process.stdout.write(res.stdout);
      if (res.stderr) process.stderr.write(res.stderr);
      if (res.error) console.error(`[harness-mvp] sandbox-run ERROR: ${res.error}`);
    }
    process.exit(res.ok ? 0 : 1);
  } catch (err) {
    console.error(`[harness-mvp] sandbox-run ERROR: ${err.message}`);
    process.exit(2);
  }
}
