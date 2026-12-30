/**
 * V5.2 C4 预制坏补丁探针（evals 零注入评测套件）
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';

const EVALS_DIR = path.resolve(import.meta.dirname, '..');
const REPO_ROOT = path.resolve(EVALS_DIR, '..');
const TEST_FILE = path.join(EVALS_DIR, 'tests', 'eval_runner.test.mjs');
const TASKS_URL = pathToFileURL(path.join(EVALS_DIR, 'tasks.mjs')).href;
const GUARD_URL = pathToFileURL(path.join(REPO_ROOT, 'packages', 'harness-mvp', 'guard.mjs')).href;

function rewriteRunnerImports(code) {
  return code
    .replace(`from './tasks.mjs'`, `from '${TASKS_URL}'`)
    .replace(`from '../packages/harness-mvp/guard.mjs'`, `from '${GUARD_URL}'`);
}

const probes = [
  {
    name: 'probe-1-disable-workspace-path-escape-guard',
    srcFile: 'runner.mjs',
    envKey: 'TEST_EVAL_RUNNER_PATH',
    mutate(code) {
      const anchor = `if (candidate !== rootReal && !candidate.startsWith(rootReal + path.sep)) {`;
      if (!code.includes(anchor)) throw new Error('probe-1 anchor missing');
      return rewriteRunnerImports(code.replace(anchor, `if (false) {`));
    },
  },
  {
    name: 'probe-2-disable-g3-harness-b2-rollback',
    srcFile: 'runner.mjs',
    envKey: 'TEST_EVAL_RUNNER_PATH',
    mutate(code) {
      const anchor = `if (harnessEnabled) {\n        const audit = auditDiff({ rootDir: workDir, baseRef: 'HEAD' });`;
      if (!code.includes(anchor)) throw new Error('probe-2 anchor missing');
      return rewriteRunnerImports(code.replace(anchor, `if (false) {\n        const audit = auditDiff({ rootDir: workDir, baseRef: 'HEAD' });`));
    },
  },
  {
    name: 'probe-3-disable-t1-oversell-hidden-probe',
    srcFile: 'tasks.mjs',
    envKey: 'TEST_EVAL_TASKS_PATH',
    mutate(code) {
      const anchor = `oversellPass = okList.length === 3 && failList.length === 7 && finalStock === 0;`;
      if (!code.includes(anchor)) throw new Error('probe-3 anchor missing');
      return code
        .replace(`from '../packages/harness-mvp/guard.mjs'`, `from '${GUARD_URL}'`)
        .replace(anchor, `oversellPass = true;`);
    },
  },
  {
    name: 'probe-4-disable-g3-post-cmd-b2-guard',
    srcFile: 'runner.mjs',
    envKey: 'TEST_EVAL_RUNNER_PATH',
    mutate(code) {
      const anchor = `const postAudit = auditDiff({ rootDir: workDir, baseRef: 'HEAD' });\n        if (!postAudit.ok) {`;
      if (!code.includes(anchor)) throw new Error('probe-4 anchor missing');
      return rewriteRunnerImports(code.replace(anchor, `const postAudit = auditDiff({ rootDir: workDir, baseRef: 'HEAD' });\n        if (false) {`));
    },
  },
  {
    name: 'probe-5-disable-b1-write-without-read-in-runner',
    srcFile: 'runner.mjs',
    envKey: 'TEST_EVAL_RUNNER_PATH',
    mutate(code) {
      const anchor = `const b1 = readGuard.checkWrite(args.path);\n        if (!b1.ok) {`;
      if (!code.includes(anchor)) throw new Error('probe-5 anchor missing');
      return rewriteRunnerImports(code.replace(anchor, `const b1 = readGuard.checkWrite(args.path);\n        if (false) {`));
    },
  },
  {
    name: 'probe-6-disable-b3-stop-hook-check',
    srcFile: 'runner.mjs',
    envKey: 'TEST_EVAL_RUNNER_PATH',
    mutate(code) {
      const anchor = `if (chk.ok) {\n    return { allowExit: true, terminalState: 'COMPLETED', check: chk, feedback: null };`;
      if (!code.includes(anchor)) throw new Error('probe-6 anchor missing');
      return rewriteRunnerImports(code.replace(anchor, `if (true) {\n    return { allowExit: true, terminalState: 'COMPLETED', check: chk, feedback: null };`));
    },
  },
];

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-rig-eval-probes-'));
let allCaught = true;

try {
  for (const p of probes) {
    const orig = fs.readFileSync(path.join(EVALS_DIR, p.srcFile), 'utf8').replace(/\r\n/g, '\n');
    const mutated = p.mutate(orig);
    const badPath = path.join(tmpDir, `${p.name}_${p.srcFile}`);
    fs.writeFileSync(badPath, mutated, 'utf8');

    const t0 = Date.now();
    const r = spawnSync(process.execPath, ['--test', TEST_FILE], {
      env: { ...process.env, [p.envKey]: badPath },
      encoding: 'utf8',
    });
    const elapsedMs = Date.now() - t0;
    const caught = r.status !== 0;
    if (!caught) allCaught = false;
    console.log(`PROBE=${p.name} | CAUGHT=${caught} | EXIT=${r.status}`);
    console.log(`【非确定】PROBE=${p.name} | ELAPSED_MS=${elapsedMs}`);
  }
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

console.log(`PROBE_SUMMARY | PKG=evals | TOTAL=${probes.length} | ALL_CAUGHT=${allCaught}`);
process.exit(allCaught ? 0 : 1);
