import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const PKG_DIR = path.resolve(import.meta.dirname, '..');
const INIT_CLI = process.env.TEST_GIT_COLLAB_PATH || path.join(PKG_DIR, 'init-collab.mjs');

function runGit(cwd, args) {
  return spawnSync('git', args, { cwd, encoding: 'utf8' });
}

test('git-collab local & dual-hook e2e: topology, worktrees.d, live client pre-commit & live server pre-receive script', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-rig-collab-'));
  try {
    const ws = path.join(tmp, 'workspace');
    const bare = path.join(tmp, 'remotes', 'demo.git');
    const init = spawnSync(
      process.execPath,
      [INIT_CLI, '--target', ws, '--bare', bare, '--agents', 'agent1,agent2', '--name', 'demo', '--skip-initial-push'],
      { encoding: 'utf8' }
    );
    assert.equal(init.status, 0, init.stderr || init.stdout);

    const mainDir = path.join(ws, 'main');
    const wt1 = path.join(ws, 'wt-agent1');
    const wt2 = path.join(ws, 'wt-agent2');
    assert.ok(fs.existsSync(mainDir));
    assert.ok(fs.existsSync(wt1));
    assert.ok(fs.existsSync(wt2));

    // Verify worktrees.d sharded descriptors & bare server config
    const reg1 = JSON.parse(fs.readFileSync(path.join(ws, 'worktrees.d', 'agent1.json'), 'utf8'));
    assert.equal(reg1.agent, 'agent1');
    assert.equal(reg1.branch, 'agent1/init');
    assert.equal(runGit(bare, ['config', '--get', 'receive.denyNonFastForwards']).stdout.trim(), 'true');
    assert.equal(runGit(bare, ['config', '--get', 'receive.denyDeletes']).stdout.trim(), 'true');

    const baseRev = runGit(mainDir, ['rev-parse', 'HEAD']).stdout.trim();

    // 1. NEGATIVE (Live client pre-commit): direct commit on main must be blocked
    fs.writeFileSync(path.join(mainDir, 'illegal.txt'), 'direct on main\n', 'utf8');
    runGit(mainDir, ['add', 'illegal.txt']);
    const badMainCommit = runGit(mainDir, ['commit', '-m', 'illegal direct commit']);
    assert.notEqual(badMainCommit.status, 0, 'direct commit on main must be blocked');
    assert.match(badMainCommit.stderr, /Direct commit on 'main' is forbidden/);

    // Produce a real bypassed single-parent commit on main to feed to real pre-receive hook script
    assert.equal(runGit(mainDir, ['commit', '--no-verify', '-m', 'bypassed single-parent commit']).status, 0);
    const singleParentRev = runGit(mainDir, ['rev-parse', 'HEAD']).stdout.trim();

    // Test real installed bare pre-receive script directly with real Git commit hashes (works even in MSYS2-restricted sandboxes)
    const preReceiveHook = path.join(bare, 'hooks', 'pre-receive');
    assert.ok(fs.existsSync(preReceiveHook));
    const runPreReceive = (stdinLine) =>
      spawnSync(process.execPath, [preReceiveHook], {
        cwd: mainDir,
        input: `${stdinLine}\n`,
        encoding: 'utf8',
      });

    // 2a. NEGATIVE (Live pre-receive): deleting ref must be blocked
    const delRef = runPreReceive(`${baseRev} ${'0'.repeat(40)} refs/heads/agent1/init`);
    assert.notEqual(delRef.status, 0, 'pre-receive must reject branch deletion');
    assert.match(delRef.stderr, /GIT-COLLAB pre-receive/);

    // 2b. NEGATIVE (Live pre-receive): single-parent direct commit to main must be blocked
    const singleMain = runPreReceive(`${baseRev} ${singleParentRev} refs/heads/main`);
    assert.notEqual(singleMain.status, 0, 'pre-receive must reject single-parent commit on main');
    assert.match(singleMain.stderr, /GIT-COLLAB pre-receive/);

    // Reset main back to baseRev
    assert.equal(runGit(mainDir, ['reset', '--hard', baseRev]).status, 0);

    // 3. NEGATIVE (Live client pre-commit): branch without allowed <agent>/ prefix must be blocked
    assert.equal(runGit(wt1, ['checkout', '-b', 'random-branch']).status, 0);
    fs.writeFileSync(path.join(wt1, 'bad-branch.txt'), 'oops\n', 'utf8');
    runGit(wt1, ['add', 'bad-branch.txt']);
    const badBranchCommit = runGit(wt1, ['commit', '-m', 'bad prefix']);
    assert.notEqual(badBranchCommit.status, 0, 'unprefixed branch commit must be blocked');
    assert.match(badBranchCommit.stderr, /GIT-COLLAB GUARD/);
    runGit(wt1, ['reset', '--hard', 'HEAD']);

    // 4. POSITIVE (Live client pre-commit): agent1 works on agent1/feat-x and commits cleanly
    assert.equal(runGit(wt1, ['checkout', '-b', 'agent1/feat-x', 'main']).status, 0);
    fs.writeFileSync(path.join(wt1, 'feature.mjs'), 'export const answer = 42;\n', 'utf8');
    runGit(wt1, ['add', 'feature.mjs']);
    const goodCommit = runGit(wt1, ['commit', '-m', 'feat: add answer']);
    assert.equal(goodCommit.status, 0, goodCommit.stderr);
    const featRev = runGit(wt1, ['rev-parse', 'HEAD']).stdout.trim();

    // 5. NEGATIVE (Live pre-receive): non-fast-forward force push (divergent amended commit) must be blocked
    fs.writeFileSync(path.join(wt1, 'feature.mjs'), 'export const answer = 99;\n', 'utf8');
    runGit(wt1, ['add', 'feature.mjs']);
    assert.equal(runGit(wt1, ['commit', '--amend', '-m', 'amended rewrite']).status, 0);
    const amendedRev = runGit(wt1, ['rev-parse', 'HEAD']).stdout.trim();
    const forcePushCheck = runPreReceive(`${featRev} ${amendedRev} refs/heads/agent1/feat-x`);
    assert.notEqual(forcePushCheck.status, 0, 'pre-receive must reject non-fast-forward force push');
    assert.match(forcePushCheck.stderr, /Non-fast-forward/);

    // 6. POSITIVE: merge --no-ff in main passes pre-commit AND resulting merge commit passes pre-receive
    const mergeRes = runGit(mainDir, ['merge', '--no-ff', 'agent1/feat-x', '-m', 'merge: agent1/feat-x']);
    assert.equal(mergeRes.status, 0, mergeRes.stderr);
    const mergeRev = runGit(mainDir, ['rev-parse', 'HEAD']).stdout.trim();
    const mergePushCheck = runPreReceive(`${baseRev} ${mergeRev} refs/heads/main`);
    assert.equal(mergePushCheck.status, 0, `pre-receive must allow --no-ff merge commit: ${mergePushCheck.stderr}`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
