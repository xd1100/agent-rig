import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const EXT_DIR = path.resolve(import.meta.dirname, '..');
const FILE_INDEX = process.env.TEST_FILE_INDEX_PATH || path.join(EXT_DIR, 'file-index.mjs');
const FSOPS_PS1 = process.env.TEST_FSOPS_PATH || path.join(EXT_DIR, 'fsops.ps1');

test('file-index: builds index, skips deep node_modules files, filters by --ext and --type', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-rig-fidx-'));
  try {
    const scanRoot = path.join(tmp, 'workspace');
    const stateDir = path.join(tmp, 'state');
    fs.mkdirSync(path.join(scanRoot, 'docs'), { recursive: true });
    fs.mkdirSync(path.join(scanRoot, 'node_modules', 'pkg-a'), { recursive: true });
    fs.writeFileSync(path.join(scanRoot, 'docs', 'power-grid.md'), '# Grid\n', 'utf8');
    fs.writeFileSync(path.join(scanRoot, 'docs', 'power-grid.pdf'), 'fake pdf', 'utf8');
    fs.writeFileSync(path.join(scanRoot, 'node_modules', 'pkg-a', 'power-grid.md'), 'deep ignored', 'utf8');

    const b = spawnSync(
      process.execPath,
      [FILE_INDEX, 'build', '--roots', scanRoot, '--state-dir', stateDir, '--json'],
      { encoding: 'utf8' }
    );
    assert.equal(b.status, 0, b.stderr || b.stdout);
    const meta = JSON.parse(b.stdout);
    assert.ok(meta.totalEntries >= 4);

    // Search .md only -> must hit docs/power-grid.md and NOT node_modules/pkg-a/power-grid.md or .pdf
    const s = spawnSync(
      process.execPath,
      [FILE_INDEX, 'search', 'power-grid', '--ext', '.md', '--state-dir', stateDir, '--json'],
      { encoding: 'utf8' }
    );
    assert.equal(s.status, 0, s.stderr);
    const sData = JSON.parse(s.stdout);
    assert.equal(sData.totalHits, 1, `expected only docs/power-grid.md, got ${JSON.stringify(sData.hits)}`);
    assert.match(sData.hits[0].path, /docs[\\/]power-grid\.md$/);

    // Directory filter
    const d = spawnSync(
      process.execPath,
      [FILE_INDEX, 'search', 'node_modules', '--type', 'dir', '--state-dir', stateDir, '--json'],
      { encoding: 'utf8' }
    );
    assert.equal(d.status, 0, d.stderr);
    assert.equal(JSON.parse(d.stdout).totalHits, 1);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('fsops.ps1 (Windows pwsh 7): preview-by-default, quarantine, undo, anti-overwrite, and protected-tree guard', { skip: process.platform !== 'win32' }, () => {
  const pwshCheck = spawnSync('pwsh', ['--version'], { encoding: 'utf8' });
  if (pwshCheck.status !== 0) return;

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-rig-fsops-'));
  try {
    const fsopsHome = path.join(tmp, 'fsops-journal');
    const qRoot = path.join(tmp, 'qroot');
    const softDir = path.join(tmp, 'protected-soft');
    const cfgFile = path.join(tmp, 'fsops-cfg.json');
    fs.mkdirSync(softDir, { recursive: true });
    // Deliberately write unnormalized forward-slash + trailing-slash path to regression-test Resolve-Full normalization
    const unnormalizedSoftDir = `${softDir.replace(/\\/g, '/')}/`;
    fs.writeFileSync(cfgFile, JSON.stringify({ softTree: [unnormalizedSoftDir] }), 'utf8');

    const targetFile = path.join(tmp, 'sample.txt');
    fs.writeFileSync(targetFile, 'important-payload-42\n', 'utf8');
    const softFile = path.join(softDir, 'guarded.txt');
    fs.writeFileSync(softFile, 'do-not-delete\n', 'utf8');

    const env = { ...process.env, FSOPS_HOME: fsopsHome, FSOPS_QROOT: qRoot, FSOPS_CONFIG: cfgFile };
    const runFsops = (args) =>
      spawnSync('pwsh', ['-NoProfile', '-File', FSOPS_PS1, ...args], { env, encoding: 'utf8' });

    // 1. Soft-protected tree rejected without -AllowProtected
    const badSoft = runFsops(['quarantine', softFile, '-Execute']);
    assert.notEqual(
      badSoft.status,
      0,
      `soft-protected path must be rejected without -AllowProtected (out=${badSoft.stdout || ''} err=${badSoft.stderr || ''})`
    );
    assert.equal(fs.existsSync(softFile), true);

    // 2. Preview-by-default (no -Execute) must NOT move file
    const prev = runFsops(['quarantine', targetFile, '-Reason', 'preview test']);
    assert.equal(prev.status, 0, prev.stderr || prev.stdout);
    assert.equal(fs.existsSync(targetFile), true, 'preview must not remove source file');

    // 3. Execute quarantine -> source disappears, journal + manifest recorded
    const qExec = runFsops(['quarantine', targetFile, '-Reason', 'real quarantine', '-Execute']);
    assert.equal(qExec.status, 0, qExec.stderr || qExec.stdout);
    assert.equal(fs.existsSync(targetFile), false, 'source must be moved to quarantine');
    const batchMatch = qExec.stdout.match(/BATCH=([^\s(]+)/);
    assert.ok(batchMatch, `expected BATCH id in stdout: ${qExec.stdout}`);
    const batchId = batchMatch[1];
    assert.ok(fs.existsSync(path.join(fsopsHome, 'journal.jsonl')));
    assert.ok(fs.existsSync(path.join(qRoot, batchId, '_fsops-manifest.jsonl')));

    // 4. Undo must refuse to overwrite if original path is newly occupied
    fs.writeFileSync(targetFile, 'blocker\n', 'utf8');
    const blockedUndo = runFsops(['undo', '-Batch', batchId, '-Execute']);
    assert.notEqual(blockedUndo.status, 0, 'undo must refuse to overwrite occupied path');
    fs.rmSync(targetFile);

    // 5. Undo succeeds cleanly and restores exact content; second undo rejected
    const undoOk = runFsops(['undo', '-Batch', batchId, '-Execute']);
    assert.equal(undoOk.status, 0, undoOk.stderr || undoOk.stdout);
    assert.equal(fs.readFileSync(targetFile, 'utf8'), 'important-payload-42\n');

    const undoAgain = runFsops(['undo', '-Batch', batchId, '-Execute']);
    assert.notEqual(undoAgain.status, 0, 'double undo must be rejected');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
