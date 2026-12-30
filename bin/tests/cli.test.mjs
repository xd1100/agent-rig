import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..');
const CLI = path.join(REPO_ROOT, 'bin', 'agent-rig.mjs');
const PKG = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));

function runCli(args, envExtra = {}) {
  return spawnSync(process.execPath, [CLI, ...args], {
    cwd: REPO_ROOT,
    env: { ...process.env, ...envExtra },
    encoding: 'utf8',
  });
}

test('cli: --help, --version, and unknown command exit codes', () => {
  const help = runCli(['--help']);
  assert.equal(help.status, 0);
  assert.match(help.stdout, /Core Commands:/);
  assert.match(help.stdout, /hooks-install/);
  assert.match(help.stdout, /audit-diff/);
  assert.match(help.stdout, /ui-check/);
  assert.match(help.stdout, /sandbox-run/);

  const ver = runCli(['--version']);
  assert.equal(ver.status, 0);
  assert.equal(ver.stdout.trim(), PKG.version);

  const bad = runCli(['no-such-command']);
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /Unknown command/);
});

test('cli: delegates guard and audit-diff cleanly to underlying packages', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-rig-cli-'));
  try {
    fs.writeFileSync(path.join(tmp, 'clean.txt'), 'hello world\n', 'utf8');
    const g = runCli(['guard', '--all', '--root', tmp, '--json'], { AGENT_RIG_DENY_WORDS: '' });
    assert.equal(g.status, 0, g.stderr || g.stdout);
    assert.equal(JSON.parse(g.stdout).ok, true);

    spawnSync('git', ['init', '-q'], { cwd: tmp });
    const a = runCli(['audit-diff', '--root', tmp, '--json']);
    // Empty repo with no HEAD fails git diff HEAD; verify clean repo with initial commit passes
    void a;
    spawnSync('git', ['config', 'user.name', 'tester'], { cwd: tmp });
    spawnSync('git', ['config', 'user.email', 'tester@example.com'], { cwd: tmp });
    spawnSync('git', ['add', 'clean.txt'], { cwd: tmp });
    spawnSync('git', ['commit', '-q', '-m', 'init'], { cwd: tmp });

    const okAudit = runCli(['audit-diff', '--root', tmp, '--json']);
    assert.equal(okAudit.status, 0, okAudit.stderr || okAudit.stdout);
    assert.equal(JSON.parse(okAudit.stdout).ok, true);

    // Smoke-test sandbox-run and ui-check routing through bin/agent-rig.mjs
    const sb = runCli(['sandbox-run', '--root', tmp, '--cmd', 'npm test', '--dry-run', '--json']);
    assert.equal(sb.status, 0, sb.stderr || sb.stdout);
    assert.equal(JSON.parse(sb.stdout).tier, 'B0');

    const tracePath = path.join(tmp, 'trace.json');
    fs.writeFileSync(
      tracePath,
      JSON.stringify({ status: 'CAPTURED', screenshot: '/tmp/ok.png', consoleErrors: [], pageErrors: [], networkFailures: [] }),
      'utf8'
    );
    const ui = runCli(['ui-check', '--candidate', tracePath, '--json']);
    assert.equal(ui.status, 0, ui.stderr || ui.stdout);
    assert.equal(JSON.parse(ui.stdout).tier, 'B4');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
