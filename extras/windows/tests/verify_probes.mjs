/**
 * V5.2 C4 预制坏补丁探针（extras/windows 包）
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const EXT_DIR = path.resolve(import.meta.dirname, '..');
const TEST_FILE = path.join(EXT_DIR, 'tests', 'windows_extras.test.mjs');

const probes = [
  {
    name: 'probe-1-disable-file-index-shallow-skip',
    srcFile: 'file-index.mjs',
    envKey: 'TEST_FILE_INDEX_PATH',
    mutate(code) {
      const anchor = `if (cfg.shallow.has(low)) continue;`;
      if (!code.includes(anchor)) throw new Error('probe-1 anchor missing');
      return code.replace(anchor, `if (false) continue;`);
    },
  },
];

if (process.platform === 'win32') {
  probes.push({
    name: 'probe-2-disable-fsops-preview-guard',
    srcFile: 'fsops.ps1',
    envKey: 'TEST_FSOPS_PATH',
    mutate(code) {
      const anchor = `if (-not $Execute) { Show-PreviewHint; return }`;
      if (!code.includes(anchor)) throw new Error('probe-2 anchor missing');
      return code.replace(anchor, `if ($false) { Show-PreviewHint; return }`);
    },
  });
}

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-rig-win-probes-'));
let allCaught = true;

try {
  for (const p of probes) {
    const orig = fs.readFileSync(path.join(EXT_DIR, p.srcFile), 'utf8').replace(/\r\n/g, '\n');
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

console.log(`PROBE_SUMMARY | PKG=extras-windows | TOTAL=${probes.length} | ALL_CAUGHT=${allCaught}`);
process.exit(allCaught ? 0 : 1);
