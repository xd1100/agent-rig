/**
 * V5.2 C4 预制坏补丁探针（Fault-Injection Probes）
 * 验证 privacy_guard.test.mjs 非水测试：注入 3 类已知坏补丁时，测试套必须 100% 精准拦下（exit != 0）。
 * 确定性结果与非确定性耗时严格分行输出。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..', '..');
const TARGET_SCANNER = path.join(REPO_ROOT, 'packages', 'privacy-guard', 'scan.mjs');
const TEST_FILE = path.join(REPO_ROOT, 'packages', 'privacy-guard', 'tests', 'privacy_guard.test.mjs');
const originalCode = fs.readFileSync(TARGET_SCANNER, 'utf8').replace(/\r\n/g, '\n');

const probes = [
  {
    name: 'probe-1-disable-staged-blob-read',
    mutate(code) {
      const anchor = `buf = readStagedBlob(rootDir, rel);`;
      if (!code.includes(anchor)) throw new Error('probe-1 anchor missing');
      return code.replace(anchor, `buf = fs.readFileSync(path.join(rootDir, rel));`);
    },
  },
  {
    name: 'probe-2-allow-inline-ignore-on-custom-deny',
    mutate(code) {
      const anchor = `if (hasInlineIgnore) continue;`;
      const beforeAnchor = `// 2. Private deny words & patterns (never bypassable by inline ignore)`;
      if (!code.includes(anchor) || !code.includes(beforeAnchor)) throw new Error('probe-2 anchor missing');
      return code.replace(beforeAnchor, `${anchor}\n    ${beforeAnchor}`);
    },
  },
  {
    name: 'probe-3-disable-non-system-drive-check',
    mutate(code) {
      const anchor = `if (!isPlaceholderDrivePath(rest)) {`;
      if (!code.includes(anchor)) throw new Error('probe-3 anchor missing');
      return code.replace(anchor, `if (false) {`);
    },
  },
  {
    name: 'probe-4-disable-forward-slash-drive-check',
    mutate(code) {
      const anchor = String.raw`([D-Z]):[\\\\/]`;
      if (!code.includes(anchor)) throw new Error('probe-4 anchor missing');
      return code.replace(anchor, String.raw`([D-Z]):\\\\`);
    },
  },
  {
    name: 'probe-5-disable-google-api-key-rule',
    mutate(code) {
      const anchor = String.raw`re: new RegExp('\\bAIza[0-9A-Za-z_-]{35}\\b'),`;
      if (!code.includes(anchor)) throw new Error('probe-5 anchor missing');
      return code.replace(anchor, `re: new RegExp('NEVER_MATCH_AIZA_PROBE'),`);
    },
  },
];

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-rig-probes-'));
let allCaught = true;

try {
  for (const p of probes) {
    const mutated = p.mutate(originalCode);
    const badPath = path.join(tmpDir, `${p.name}.mjs`);
    fs.writeFileSync(badPath, mutated, 'utf8');

    const t0 = Date.now();
    const r = spawnSync(process.execPath, ['--test', TEST_FILE], {
      env: { ...process.env, TEST_SCANNER_PATH: badPath },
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

console.log(`PROBE_SUMMARY | TOTAL=${probes.length} | ALL_CAUGHT=${allCaught}`);
process.exit(allCaught ? 0 : 1);
