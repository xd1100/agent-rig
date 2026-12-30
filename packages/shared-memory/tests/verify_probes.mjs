/**
 * V5.2 C4 预制坏补丁探针（shared-memory 包）
 * 刻意注入 4 类已知坏实现退化，实证测试套 100% 精准拦下（exit != 0）。
 * 确定性结果与非确定性耗时严格分行输出。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const PKG_DIR = path.resolve(import.meta.dirname, '..');
const TEST_FILE = path.join(PKG_DIR, 'tests', 'shared_memory.test.mjs');

const filesToCopy = ['config.mjs', 'security.mjs', 'memctl.mjs', 'review-set.mjs'];

const probes = [
  {
    name: 'probe-1-disable-path-confinement',
    targetFile: 'security.mjs',
    mutate(code) {
      const a1 = `if (!rel || rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) {`;
      const a2 = `if (realRel === '..' || realRel.startsWith('..' + path.sep) || path.isAbsolute(realRel)) {`;
      if (!code.includes(a1) || !code.includes(a2)) throw new Error('probe-1 anchor missing');
      return code.replace(a1, `if (false) {`).replace(a2, `if (false) {`);
    },
  },
  {
    name: 'probe-5-disable-symlink-realpath-guard',
    targetFile: 'security.mjs',
    mutate(code) {
      const anchor = `if (realRel === '..' || realRel.startsWith('..' + path.sep) || path.isAbsolute(realRel)) {`;
      if (!code.includes(anchor)) throw new Error('probe-5 anchor missing');
      return code.replace(anchor, `if (false) {`);
    },
  },
  {
    name: 'probe-2-corrupt-body-status-regex',
    targetFile: 'memctl.mjs',
    mutate(code) {
      const anchor = `fs.writeFileSync(src, setFrontmatterStatus(txt, 'merged'), 'utf8');`;
      if (!code.includes(anchor)) throw new Error('probe-2 anchor missing');
      return code.replace(anchor, `fs.writeFileSync(src, txt.replace(/^status:.*$/m, 'status: merged'), 'utf8');`);
    },
  },
  {
    name: 'probe-3-disable-atomic-propose-wx',
    targetFile: 'memctl.mjs',
    mutate(code) {
      const anchor = `fs.writeFileSync(candidate, content, { encoding: 'utf8', flag: 'wx' });`;
      if (!code.includes(anchor)) throw new Error('probe-3 anchor missing');
      return code.replace(anchor, `fs.writeFileSync(candidate, content, { encoding: 'utf8' });`);
    },
  },
  {
    name: 'probe-4-drop-review-set-path-guard',
    targetFile: 'review-set.mjs',
    mutate(code) {
      const anchor = `const safe = resolveWithinRoot(ROOT, opt.file);\nif (!safe || safe.rel === '_meta.json') {`;
      if (!code.includes(anchor)) throw new Error('probe-4 anchor missing');
      return code.replace(anchor, `const safe = { abs: require_noop_unused ? '' : (await import('node:path')).default.join(ROOT, opt.file), rel: opt.file };\nif (false) {`).replace('require_noop_unused ? \'\' : ', '');
    },
  },
];

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-rig-mem-probes-'));
let allCaught = true;

try {
  for (const p of probes) {
    const sub = path.join(tmpRoot, p.name);
    fs.mkdirSync(sub, { recursive: true });
    for (const f of filesToCopy) {
      fs.copyFileSync(path.join(PKG_DIR, f), path.join(sub, f));
    }
    const targetPath = path.join(sub, p.targetFile);
    const mutated = p.mutate(fs.readFileSync(targetPath, 'utf8').replace(/\r\n/g, '\n'));
    fs.writeFileSync(targetPath, mutated, 'utf8');

    const t0 = Date.now();
    const r = spawnSync(process.execPath, ['--test', TEST_FILE], {
      env: {
        ...process.env,
        TEST_MEMCTL_PATH: path.join(sub, 'memctl.mjs'),
        TEST_REVIEW_SET_PATH: path.join(sub, 'review-set.mjs'),
      },
      encoding: 'utf8',
    });
    const elapsedMs = Date.now() - t0;
    const caught = r.status !== 0;
    if (!caught) allCaught = false;
    console.log(`PROBE=${p.name} | CAUGHT=${caught} | EXIT=${r.status}`);
    console.log(`【非确定】PROBE=${p.name} | ELAPSED_MS=${elapsedMs}`);
  }
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}

console.log(`PROBE_SUMMARY | PKG=shared-memory | TOTAL=${probes.length} | ALL_CAUGHT=${allCaught}`);
process.exit(allCaught ? 0 : 1);
