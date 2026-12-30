/**
 * V5.2 C4 预制坏补丁探针（git-collab 包）
 * 刻意注入 2 类已知坏实现退化（破坏客户端 main 直提交拦截 / 破坏服务端单亲提交拦截），实证测试套 100% 拦下。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const PKG_DIR = path.resolve(import.meta.dirname, '..');
const SRC = path.join(PKG_DIR, 'init-collab.mjs');
const TEST_FILE = path.join(PKG_DIR, 'tests', 'git_collab.test.mjs');
const originalCode = fs.readFileSync(SRC, 'utf8').replace(/\r\n/g, '\n');

const probes = [
  {
    name: 'probe-1-disable-client-main-commit-guard',
    mutate(code) {
      const anchor = `if (branch === 'main' || branch === 'master') {`;
      if (!code.includes(anchor)) throw new Error('probe-1 anchor missing');
      return code.replace(anchor, `if (false) {`);
    },
  },
  {
    name: 'probe-2-disable-server-single-parent-guard',
    mutate(code) {
      const anchor = `if (parents.length < 3) {`;
      if (!code.includes(anchor)) throw new Error('probe-2 anchor missing');
      return code.replace(anchor, `if (false) {`);
    },
  },
];

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-rig-collab-probes-'));
let allCaught = true;

try {
  for (const p of probes) {
    const badPath = path.join(tmpDir, `${p.name}.mjs`);
    fs.writeFileSync(badPath, p.mutate(originalCode), 'utf8');

    const t0 = Date.now();
    const r = spawnSync(process.execPath, ['--test', TEST_FILE], {
      env: { ...process.env, TEST_GIT_COLLAB_PATH: badPath },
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

console.log(`PROBE_SUMMARY | PKG=git-collab | TOTAL=${probes.length} | ALL_CAUGHT=${allCaught}`);
process.exit(allCaught ? 0 : 1);
