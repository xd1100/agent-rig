import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

import { installPreCommitHook, resolveShebang } from '../install-hooks.mjs';

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..', '..');
const SCANNER = process.env.TEST_SCANNER_PATH || path.join(REPO_ROOT, 'packages', 'privacy-guard', 'scan.mjs');

function makeTempRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-rig-guard-'));
  spawnSync('git', ['init', '-q'], { cwd: dir, encoding: 'utf8' });
  spawnSync('git', ['config', 'user.name', 'test-runner'], { cwd: dir, encoding: 'utf8' });
  spawnSync('git', ['config', 'user.email', 'runner@example.com'], { cwd: dir, encoding: 'utf8' });
  return dir;
}

function runScanner(args, envExtra = {}) {
  return spawnSync(process.execPath, [SCANNER, ...args], {
    env: { ...process.env, AGENT_RIG_DENY_WORDS: '', ...envExtra },
    encoding: 'utf8',
  });
}

test('positive: clean files and placeholder example paths pass with exit 0', () => {
  const dir = makeTempRepo();
  try {
    fs.mkdirSync(path.join(dir, 'docs'), { recursive: true });
    const cleanText = [
      '# Example Guide',
      'Placeholder Unix: /home/alice/project',
      'Placeholder macOS: /Users/demo/workspace',
      'Placeholder Win: ' + ['C:', '\\', 'Users', '\\', 'your-user', '\\', 'code'].join(''),
      'Placeholder Win fwd: C:/Users/demo/workspace',
      'Placeholder Drive: ' + ['D:', '\\', '<SHARED_ROOT>', '\\', 'memory'].join(''),
      'Placeholder Drive fwd: file:///D:/example/project',
      'Template env is safe: .env.example',
    ].join('\n');
    fs.writeFileSync(path.join(dir, 'docs', 'guide.md'), cleanText, 'utf8');
    fs.writeFileSync(path.join(dir, '.env.example'), 'API_KEY=replace-me\n', 'utf8');

    const res = runScanner(['--all', '--root', dir, '--json']);
    assert.equal(res.status, 0, res.stderr || res.stdout);
    const data = JSON.parse(res.stdout);
    assert.equal(data.ok, true);
    assert.equal(data.findingsCount, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('negative: blocks hardcoded user homes, Windows non-system drive paths, secrets, and forbidden filenames', () => {
  const dir = makeTempRepo();
  try {
    const winUser = ['C:', '\\', 'Users', '\\', 'realperson99', '\\', 'secret.txt'].join('');
    const winUserFwd = ['C:', '/', 'Users', '/', 'realperson99', '/', 'secret.txt'].join('');
    const unixUser = '/' + 'home' + '/' + 'jdoe99/notes.md';
    const winDrive = ['D:', '\\', 'my-private-vault', '\\', 'data.json'].join('');
    const winDriveFwd = ['file:///', 'D:', '/', 'my-private-vault', '/', 'data.json'].join('');
    const fakeGh = ['ghp', '_', 'A'.repeat(24)].join('');
    const fakeSk = ['sk', '-', 'B'.repeat(24)].join('');
    const fakeGoogle = ['AIza', 'X'.repeat(35)].join('');
    const fakePem = ['-----BEGIN ', 'PRIVATE KEY-----'].join('');

    fs.writeFileSync(
      path.join(dir, 'bad.txt'),
      [winUser, unixUser, winDrive, fakeGh, fakeSk, fakeGoogle, fakePem].join('\n'),
      'utf8'
    );
    fs.writeFileSync(path.join(dir, 'fwd.md'), [winUserFwd, winDriveFwd].join('\n'), 'utf8');
    fs.writeFileSync(path.join(dir, '.env'), 'SECRET=123\n', 'utf8');
    fs.writeFileSync(path.join(dir, 'my.local.json'), '{}\n', 'utf8');

    const res = runScanner(['--all', '--root', dir, '--json']);
    assert.equal(res.status, 1, 'violations must fail with exit 1');
    const data = JSON.parse(res.stdout);
    const rules = new Set(data.findings.map((f) => f.rule));
    assert.ok(rules.has('hardcoded-user-home'), 'must catch real user home');
    assert.ok(rules.has('hardcoded-windows-drive'), 'must catch non-system Windows drive path');
    assert.ok(
      data.findings.some((f) => f.file === 'fwd.md' && f.rule === 'hardcoded-user-home'),
      'must catch forward-slash Windows user home'
    );
    assert.ok(
      data.findings.some((f) => f.file === 'fwd.md' && f.rule === 'hardcoded-windows-drive'),
      'must catch forward-slash Windows non-system drive path'
    );
    assert.ok(rules.has('secret-github-token'), 'must catch GitHub token');
    assert.ok(rules.has('secret-api-key-sk'), 'must catch sk- API key');
    assert.ok(rules.has('secret-google-api-key'), 'must catch Google/Gemini AIza API key');
    assert.ok(rules.has('secret-private-key'), 'must catch private key header');
    assert.ok(rules.has('forbidden-env-file'), 'must catch .env file');
    assert.ok(rules.has('forbidden-local-config'), 'must catch *.local.json');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('negative: private deny words from local config or env cannot be bypassed by inline ignore comment', () => {
  const dir = makeTempRepo();
  try {
    fs.writeFileSync(path.join(dir, '.gitignore'), '*.local.json\n', 'utf8');
    fs.mkdirSync(path.join(dir, 'config'), { recursive: true });
    const secretWord = 'PrivateNickNameXYZ';
    fs.writeFileSync(
      path.join(dir, 'config', 'privacy-guard.local.json'),
      JSON.stringify({ extraDenyWords: [secretWord] }),
      'utf8'
    );
    fs.writeFileSync(
      path.join(dir, 'note.md'),
      `Mentioning ${secretWord} // privacy-guard-ignore\n`,
      'utf8'
    );

    const res = runScanner(['--all', '--root', dir, '--json']);
    assert.equal(res.status, 1, 'private deny word must not be bypassed by inline ignore');
    const data = JSON.parse(res.stdout);
    assert.ok(
      data.findings.some((f) => f.file === 'note.md' && f.rule === 'custom-deny-word'),
      `must hit custom-deny-word on note.md specifically, got: ${JSON.stringify(data.findings)}`
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('e2e git pre-commit hook: works in both CJS and ESM ("type":"module") repos, blocks dirty staged blob, allows clean commit', () => {
  for (const isEsm of [false, true]) {
    const dir = makeTempRepo();
    try {
      if (isEsm) {
        fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'esm-test', type: 'module' }), 'utf8');
      }
      // Install scanner and direct-Node pre-commit hook inside temp repo (zero MSYS2 dependency)
      const targetScannerDir = path.join(dir, 'packages', 'privacy-guard');
      fs.mkdirSync(targetScannerDir, { recursive: true });
      fs.copyFileSync(SCANNER, path.join(targetScannerDir, 'scan.mjs'));
      installPreCommitHook(dir);

      // Stage a dirty file containing a hardcoded token, then clean working tree WITHOUT re-staging
      const dirtyFile = path.join(dir, 'app.js');
      const fakeToken = ['sk', '-', 'Z'.repeat(28)].join('');
      fs.writeFileSync(dirtyFile, `const token = "${fakeToken}";\n`, 'utf8');
      spawnSync('git', ['add', 'app.js'], { cwd: dir, encoding: 'utf8' });
      fs.writeFileSync(dirtyFile, 'const token = process.env.API_TOKEN;\n', 'utf8');

      // Commit MUST be blocked specifically by privacy-guard (not by shell or ESM crash)
      const badCommit = spawnSync('git', ['commit', '-m', 'attempt dirty staged blob'], {
        cwd: dir,
        encoding: 'utf8',
      });
      assert.notEqual(badCommit.status, 0, `pre-commit hook must block dirty staged blob (isEsm=${isEsm})`);
      assert.match(
        badCommit.stderr,
        /\[privacy-guard\] BLOCKED \(staged\)/,
        `hook must block via privacy-guard rule (isEsm=${isEsm}), got stderr: ${badCommit.stderr}`
      );

      // Re-stage the clean version -> commit MUST succeed
      spawnSync('git', ['add', 'app.js'], { cwd: dir, encoding: 'utf8' });
      const goodCommit = spawnSync('git', ['commit', '-m', 'clean commit'], {
        cwd: dir,
        encoding: 'utf8',
      });
      assert.equal(goodCommit.status, 0, `clean commit failed (isEsm=${isEsm}): ${goodCommit.stderr || goodCommit.stdout}`);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

test('e2e composable --with-collab hook: blocks direct commit on main, blocks dirty staged blob on agent branch, allows clean commit', () => {
  const dir = makeTempRepo();
  try {
    spawnSync('git', ['branch', '-M', 'main'], { cwd: dir, encoding: 'utf8' });
    const targetScannerDir = path.join(dir, 'packages', 'privacy-guard');
    fs.mkdirSync(targetScannerDir, { recursive: true });
    fs.copyFileSync(SCANNER, path.join(targetScannerDir, 'scan.mjs'));
    fs.writeFileSync(path.join(dir, 'README.md'), '# Init\n', 'utf8');
    spawnSync('git', ['add', 'README.md'], { cwd: dir, encoding: 'utf8' });
    spawnSync('git', ['commit', '-m', 'init'], { cwd: dir, encoding: 'utf8' });

    installPreCommitHook(dir, { withCollab: true });

    // Direct commit on main MUST be blocked by GIT-COLLAB GUARD
    fs.writeFileSync(path.join(dir, 'README.md'), '# Direct edit\n', 'utf8');
    spawnSync('git', ['add', 'README.md'], { cwd: dir, encoding: 'utf8' });
    const mainCommit = spawnSync('git', ['commit', '-m', 'bad main'], { cwd: dir, encoding: 'utf8' });
    assert.notEqual(mainCommit.status, 0);
    assert.match(mainCommit.stderr, /\[GIT-COLLAB GUARD\] Direct commit on 'main' is forbidden/);

    // Switch to valid agent branch; dirty staged blob MUST still be blocked by privacy-guard
    spawnSync('git', ['checkout', '-q', '-b', 'agy/test-topic'], { cwd: dir, encoding: 'utf8' });
    const fakeKey = ['AIza', 'Q'.repeat(35)].join('');
    fs.writeFileSync(path.join(dir, 'leak.txt'), `key=${fakeKey}\n`, 'utf8');
    spawnSync('git', ['add', 'leak.txt'], { cwd: dir, encoding: 'utf8' });
    const dirtyCommit = spawnSync('git', ['commit', '-m', 'bad secret'], { cwd: dir, encoding: 'utf8' });
    assert.notEqual(dirtyCommit.status, 0);
    assert.match(dirtyCommit.stderr, /\[privacy-guard\] BLOCKED \(staged\)/);

    // Unstage leak & commit clean README change -> MUST succeed
    spawnSync('git', ['reset', 'HEAD', 'leak.txt'], { cwd: dir, encoding: 'utf8' });
    const okCommit = spawnSync('git', ['commit', '-m', 'clean topic commit'], { cwd: dir, encoding: 'utf8' });
    assert.equal(okCommit.status, 0, okCommit.stderr || okCommit.stdout);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('resolveShebang: adaptive direct-Node when space-free, env fallback when path contains spaces', () => {
  assert.equal(resolveShebang('auto', 'D:/example/nodejs/node.exe'), '#!D:/example/nodejs/node.exe');
  assert.equal(resolveShebang('auto', 'C:\\Program Files\\nodejs\\node.exe'), '#!/usr/bin/env node');
  assert.equal(resolveShebang('env', 'D:/example/nodejs/node.exe'), '#!/usr/bin/env node');
  assert.equal(resolveShebang('direct', 'C:\\Program Files\\nodejs\\node.exe'), '#!C:/Program Files/nodejs/node.exe');
});

test('e2e external repo (no packages/ dir): default and --with-collab hooks invoke agent-rig fallback scanner', () => {
  for (const withCollab of [false, true]) {
    const dir = makeTempRepo();
    try {
      spawnSync('git', ['branch', '-M', 'main'], { cwd: dir, encoding: 'utf8' });
      fs.writeFileSync(path.join(dir, 'README.md'), '# External Project\n', 'utf8');
      spawnSync('git', ['add', 'README.md'], { cwd: dir, encoding: 'utf8' });
      spawnSync('git', ['commit', '-m', 'init external'], { cwd: dir, encoding: 'utf8' });

      installPreCommitHook(dir, { withCollab, fallbackScanner: SCANNER });
      if (withCollab) {
        spawnSync('git', ['checkout', '-q', '-b', 'agy/ext-check'], { cwd: dir, encoding: 'utf8' });
      }

      const fakeKey = ['AIza', 'E'.repeat(35)].join('');
      fs.writeFileSync(path.join(dir, 'app.js'), `const k = "${fakeKey}";\n`, 'utf8');
      spawnSync('git', ['add', 'app.js'], { cwd: dir, encoding: 'utf8' });
      const blocked = spawnSync('git', ['commit', '-m', 'leak in external repo'], { cwd: dir, encoding: 'utf8' });
      assert.notEqual(blocked.status, 0, `external repo hook must block leak (withCollab=${withCollab})`);
      assert.match(blocked.stderr, /\[privacy-guard\] BLOCKED \(staged\)/);

      fs.writeFileSync(path.join(dir, 'app.js'), 'const k = process.env.API_KEY;\n', 'utf8');
      spawnSync('git', ['add', 'app.js'], { cwd: dir, encoding: 'utf8' });
      const ok = spawnSync('git', ['commit', '-m', 'clean external commit'], { cwd: dir, encoding: 'utf8' });
      assert.equal(ok.status, 0, ok.stderr || ok.stdout);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});
