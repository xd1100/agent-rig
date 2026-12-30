/**
 * V5.2 C4 预制坏补丁探针（harness-mvp 包：覆盖 B0/B0-lite、B1、B2、B3 双终态、B4 与 B5 共 12 个探针）
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const PKG_DIR = path.resolve(import.meta.dirname, '..');
const SRC = path.join(PKG_DIR, 'guard.mjs');
const SANDBOX_SRC = path.join(PKG_DIR, 'sandbox.mjs');
const TEST_FILE = path.join(PKG_DIR, 'tests', 'harness_mvp.test.mjs');
const originalCode = fs.readFileSync(SRC, 'utf8').replace(/\r\n/g, '\n');
const originalSandboxCode = fs.readFileSync(SANDBOX_SRC, 'utf8').replace(/\r\n/g, '\n');

const probes = [
  {
    name: 'probe-1-disable-existing-test-node-guard',
    mutate(code) {
      const anchor = `if (!cur) {\n      issues.push({\n        file: rel,\n        rule: 'test-node-deleted-or-renamed',`;
      if (!code.includes(anchor)) throw new Error('probe-1 anchor missing');
      return code.replace(anchor, `if (false) {\n      issues.push({\n        file: rel,\n        rule: 'test-node-deleted-or-renamed',`);
    },
  },
  {
    name: 'probe-2-disable-suppression-directive-check',
    mutate(code) {
      const anchor = `if (sp.re.test(added)) {`;
      if (!code.includes(anchor)) throw new Error('probe-2 anchor missing');
      return code.replace(anchor, `if (false) {`);
    },
  },
  {
    name: 'probe-3-disable-b3-artifact-hash-check',
    mutate(code) {
      const anchor = `(e) => !e.isNoop && e.exitCode === 0 && e.artifactHash === currentHash`;
      if (!code.includes(anchor)) throw new Error('probe-3 anchor missing');
      return code.replace(anchor, `(e) => !e.isNoop && e.exitCode === 0`);
    },
  },
  {
    name: 'probe-4-disable-doc-suppression-exemption',
    mutate(code) {
      const anchor = `if (!status.startsWith('D') && !isDocOnly && !allowed.has(file)) {`;
      if (!code.includes(anchor)) throw new Error('probe-4 anchor missing');
      return code.replace(anchor, `if (!status.startsWith('D') && !allowed.has(file)) {`);
    },
  },
  {
    name: 'probe-5-disable-block-comment-skip',
    mutate(code) {
      const anchor = `if (ch === '/' && source[i + 1] === '*') {`;
      if (!code.includes(anchor)) throw new Error('probe-5 anchor missing');
      return code.replace(anchor, `if (false) {`);
    },
  },
  {
    name: 'probe-6-disable-b0-destructive-guard',
    mutate(code) {
      const anchor = `if (!allowIrreversible) {`;
      if (!code.includes(anchor)) throw new Error('probe-6 anchor missing');
      return code.replace(anchor, `if (false) {`);
    },
  },
  {
    name: 'probe-7-disable-b1-read-before-write',
    mutate(code) {
      const anchor = `if (!readHashes.has(rel)) {`;
      if (!code.includes(anchor)) throw new Error('probe-7 anchor missing');
      return code.replace(anchor, `if (false) {`);
    },
  },
  {
    name: 'probe-8-disable-b5-l2-escalation',
    mutate(code) {
      const anchor = `if (st.l1Count === 0 && st.totalFailures < maxWriteTurns) {`;
      if (!code.includes(anchor)) throw new Error('probe-8 anchor missing');
      return code.replace(anchor, `if (true) {`);
    },
  },
  {
    name: 'probe-9-disable-b3-escalation-proof-check',
    mutate(code) {
      const anchor = `if (!escalationProof || typeof escalationProof !== 'object' || !allowedKinds.has(escalationProof.kind)) {`;
      if (!code.includes(anchor)) throw new Error('probe-9 anchor missing');
      return code.replace(anchor, `if (false) {`);
    },
  },
  {
    name: 'probe-10-disable-b4-new-console-error-block',
    mutate(code) {
      const anchor = `if (count > prevCount) {\n      violations.push({\n        rule: 'b4-new-console-error',`;
      if (!code.includes(anchor)) throw new Error('probe-10 anchor missing');
      return code.replace(anchor, `if (false) {\n      violations.push({\n        rule: 'b4-new-console-error',`);
    },
  },
  {
    name: 'probe-11-disable-b4-screenshot-required',
    mutate(code) {
      const anchor = `if (cand.status !== 'CAPTURED' || !hasScreenshot || !hasConsole || !hasPageErrors || !hasNetwork) {`;
      if (!code.includes(anchor)) throw new Error('probe-11 anchor missing');
      return code.replace(anchor, `if (false) {`);
    },
  },
  {
    name: 'probe-12-disable-b0-sandbox-network-none',
    target: 'sandbox',
    mutate(code) {
      const anchor = `if (!allowNetwork) {\n    args.push('--network=none');\n  }`;
      if (!code.includes(anchor)) throw new Error('probe-12 anchor missing');
      return code.replace(anchor, `if (false) {\n    args.push('--network=none');\n  }`);
    },
  },
];

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-rig-harness-probes-'));
let allCaught = true;

try {
  for (const p of probes) {
    const isSandbox = p.target === 'sandbox';
    const baseSrc = isSandbox ? originalSandboxCode : originalCode;
    const envKey = isSandbox ? 'TEST_HARNESS_SANDBOX_PATH' : 'TEST_HARNESS_GUARD_PATH';
    const badPath = path.join(tmpDir, `${p.name}.mjs`);
    fs.writeFileSync(badPath, p.mutate(baseSrc), 'utf8');

    const t0 = Date.now();
    const r = spawnSync(process.execPath, ['--test', TEST_FILE], {
      env: { ...process.env, [envKey]: badPath },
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

console.log(`PROBE_SUMMARY | PKG=harness-mvp | TOTAL=${probes.length} | ALL_CAUGHT=${allCaught}`);
process.exit(allCaught ? 0 : 1);
