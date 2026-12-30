/**
 * V5.2 C4 预制坏补丁探针（prompt-sync 包）
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const PKG_DIR = path.resolve(import.meta.dirname, '..');
const SRC = path.join(PKG_DIR, 'sync.mjs');
const TEST_FILE = path.join(PKG_DIR, 'tests', 'prompt_sync.test.mjs');
const originalCode = fs.readFileSync(SRC, 'utf8').replace(/\r\n/g, '\n');

const probes = [
  {
    name: 'probe-1-disable-skill-name-validation',
    mutate(code) {
      const anchor = `if (!SKILL_NAME_RE.test(String(skillName || ''))) {`;
      if (!code.includes(anchor)) throw new Error('probe-1 anchor missing');
      return code.replace(anchor, `if (false) {`);
    },
  },
  {
    name: 'probe-2-ignore-dry-run-flag',
    mutate(code) {
      const anchor = `if (!dryRun) {\n      fs.mkdirSync(path.dirname(targetAbs), { recursive: true });`;
      if (!code.includes(anchor)) throw new Error('probe-2 anchor missing');
      return code.replace(anchor, `if (true) {\n      fs.mkdirSync(path.dirname(targetAbs), { recursive: true });`);
    },
  },
  {
    name: 'probe-3-disable-agent-rig-root-replace',
    mutate(code) {
      const anchor = `const core = rawCore.replaceAll('<AGENT_RIG_ROOT>', resolvedRigRoot);`;
      if (!code.includes(anchor)) throw new Error('probe-3 anchor missing');
      return code.replace(anchor, `const core = rawCore;`);
    },
  },
  {
    name: 'probe-4-regress-en-skills-to-zh',
    mutate(code) {
      const anchor = `const specsBase = norm === 'en' ? path.join(REPO_ROOT, 'specs', 'en') : path.join(REPO_ROOT, 'specs');`;
      if (!code.includes(anchor)) throw new Error('probe-4 anchor missing');
      return code.replace(anchor, `const specsBase = path.join(REPO_ROOT, 'specs');`);
    },
  },
];

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-rig-psync-probes-'));
let allCaught = true;

try {
  for (const p of probes) {
    const badPath = path.join(tmpDir, `${p.name}.mjs`);
    fs.writeFileSync(badPath, p.mutate(originalCode), 'utf8');

    const t0 = Date.now();
    const r = spawnSync(process.execPath, ['--test', TEST_FILE], {
      env: { ...process.env, TEST_PROMPT_SYNC_PATH: badPath },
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

console.log(`PROBE_SUMMARY | PKG=prompt-sync | TOTAL=${probes.length} | ALL_CAUGHT=${allCaught}`);
process.exit(allCaught ? 0 : 1);
