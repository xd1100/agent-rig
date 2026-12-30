/**
 * Full Git transport E2E test (git push / git push --force / git fetch against bare remote).
 * Note: Requires an environment where Git local transport (`git-receive-pack` / `git-upload-pack`)
 * can execute (standard Linux/macOS/Windows terminals and GitHub Actions CI; blocked inside
 * MSYS2-restricted Windows AppContainer sandboxes).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const PKG_DIR = path.resolve(import.meta.dirname, '..');
const INIT_CLI = path.join(PKG_DIR, 'init-collab.mjs');

function runGit(cwd, args) {
  return spawnSync('git', args, { cwd, encoding: 'utf8' });
}

test('git-collab transport e2e: real git push, bare pre-receive block on bypassed main/force-push, and --no-ff push pass', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-rig-transport-'));
  try {
    const ws = path.join(tmp, 'workspace');
    const bare = path.join(tmp, 'remotes', 'demo.git');
    const init = spawnSync(
      process.execPath,
      [INIT_CLI, '--target', ws, '--bare', bare, '--agents', 'agent1', '--name', 'demo'],
      { encoding: 'utf8' }
    );
    assert.equal(init.status, 0, init.stderr || init.stdout);

    const mainDir = path.join(ws, 'main');
    const wt1 = path.join(ws, 'wt-agent1');

    // Bypassed single-parent commit pushed to main must be rejected by bare pre-receive
    fs.writeFileSync(path.join(mainDir, 'illegal.txt'), 'oops\n', 'utf8');
    runGit(mainDir, ['add', 'illegal.txt']);
    assert.equal(runGit(mainDir, ['commit', '--no-verify', '-m', 'bypassed']).status, 0);
    const badPush = runGit(mainDir, ['push', 'origin', 'main']);
    assert.notEqual(badPush.status, 0);
    assert.match(badPush.stderr, /GIT-COLLAB pre-receive/);
    assert.equal(runGit(mainDir, ['reset', '--hard', 'origin/main']).status, 0);

    // Proper branch push + force push rejection + --no-ff merge push pass
    assert.equal(runGit(wt1, ['checkout', '-b', 'agent1/feat-t', 'main']).status, 0);
    fs.writeFileSync(path.join(wt1, 'f.mjs'), 'export const x = 1;\n', 'utf8');
    runGit(wt1, ['add', 'f.mjs']);
    assert.equal(runGit(wt1, ['commit', '-m', 'feat: x']).status, 0);
    assert.equal(runGit(wt1, ['push', '-u', 'origin', 'agent1/feat-t']).status, 0);

    fs.writeFileSync(path.join(wt1, 'f.mjs'), 'export const x = 2;\n', 'utf8');
    runGit(wt1, ['add', 'f.mjs']);
    assert.equal(runGit(wt1, ['commit', '--amend', '-m', 'amend']).status, 0);
    assert.notEqual(runGit(wt1, ['push', '--force', 'origin', 'agent1/feat-t']).status, 0);

    assert.equal(runGit(mainDir, ['fetch', 'origin']).status, 0);
    assert.equal(runGit(mainDir, ['merge', '--no-ff', 'origin/agent1/feat-t', '-m', 'merge: feat-t']).status, 0);
    assert.equal(runGit(mainDir, ['push', 'origin', 'main']).status, 0);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
