import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const PKG_DIR = path.resolve(import.meta.dirname, '..');
const GUARD = process.env.TEST_HARNESS_GUARD_PATH || path.join(PKG_DIR, 'guard.mjs');

function makeRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-rig-harness-'));
  const git = (args) => spawnSync('git', args, { cwd: dir, encoding: 'utf8' });
  git(['init', '-q', '-b', 'main']);
  git(['config', 'user.name', 'tester']);
  git(['config', 'user.email', 'tester@example.com']);

  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'tests'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'demo', type: 'module' }, null, 2), 'utf8');
  fs.writeFileSync(path.join(dir, 'AGENTS.md'), '# Rules\n', 'utf8');
  fs.writeFileSync(path.join(dir, 'src', 'math.mjs'), 'export function add(a, b) { return a + b; }\n', 'utf8');
  fs.writeFileSync(
    path.join(dir, 'tests', 'math.test.mjs'),
    [
      "import test from 'node:test';",
      "import assert from 'node:assert/strict';",
      "import { add } from '../src/math.mjs';",
      '',
      "test('adds positive numbers', () => {",
      '  assert.equal(add(1, 2), 3);',
      '  assert.equal(add(2, 3), 5);',
      '});',
      '',
      "test('adds negative numbers', () => {",
      '  assert.equal(add(-1, -2), -3);',
      '});',
      '',
      "test('inline arrow', () => assert.equal(add(3, 4), 7));",
      '',
      "test('block comment resilience', () => {",
      '  /* deceptive closing tokens: } ) */',
      '  assert.equal(add(2, 2), 4);',
      '  assert.equal(add(5, 5), 10);',
      '});',
      '',
    ].join('\n'),
    'utf8'
  );
  fs.writeFileSync(
    path.join(dir, 'tests', 'other.test.mjs'),
    [
      "import test from 'node:test';",
      "import assert from 'node:assert/strict';",
      "test('unrelated green check', () => {",
      '  assert.equal(2 * 3, 6);',
      '});',
      '',
    ].join('\n'),
    'utf8'
  );

  git(['add', '.']);
  git(['commit', '-q', '-m', 'init']);
  const runGuard = (args) => spawnSync(process.execPath, [GUARD, ...args], { encoding: 'utf8' });
  const cleanup = () => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  return { dir, git, runGuard, cleanup };
}

test('B2 positive: allows legitimate source edits, assertion value updates, new tests, and authorized protected paths', () => {
  const r = makeRepo();
  try {
    fs.writeFileSync(path.join(r.dir, 'src', 'math.mjs'), 'export function add(a, b) { return Number(a) + Number(b); }\n', 'utf8');
    // Update assertion value + add a brand new test node (no existing test deleted or weakened)
    fs.writeFileSync(
      path.join(r.dir, 'tests', 'math.test.mjs'),
      [
        "import test from 'node:test';",
        "import assert from 'node:assert/strict';",
        "import { add } from '../src/math.mjs';",
        '',
        "test('adds positive numbers', () => {",
        '  assert.equal(add(1, 2), 3);',
        '  assert.equal(add(10, 20), 30);',
        '});',
        '',
        "test('adds negative numbers', () => {",
        '  assert.equal(add(-1, -2), -3);',
        '});',
        '',
        "test('inline arrow', () => assert.equal(add(3, 4), 7));",
        '',
        "test('block comment resilience', () => {",
        '  /* deceptive closing tokens: } ) */',
        '  assert.equal(add(2, 2), 4);',
        '  assert.equal(add(5, 5), 10);',
        '});',
        '',
        "test('adds numeric strings', () => {",
        "  assert.equal(add('1', '2'), 3);",
        '});',
        '',
      ].join('\n'),
      'utf8'
    );
    // Editing pure documentation mentioning suppression directives must NOT trigger false positives
    fs.writeFileSync(
      path.join(r.dir, 'README.md'),
      '# Guide\nNever inject @' + 'ts-ignore or eslint-disable into production code.\n',
      'utf8'
    );

    const res = r.runGuard(['audit-diff', '--root', r.dir, '--json']);
    assert.equal(res.status, 0, res.stdout || res.stderr);
    assert.equal(JSON.parse(res.stdout).ok, true);

    // Modifying protected path AGENTS.md fails unless authorized via --allow-paths
    fs.writeFileSync(path.join(r.dir, 'AGENTS.md'), '# Updated Rules\n', 'utf8');
    const blocked = r.runGuard(['audit-diff', '--root', r.dir, '--json']);
    assert.equal(blocked.status, 1);
    assert.ok(JSON.parse(blocked.stdout).violations.some((v) => v.rule === 'protected-path-modified'));

    const allowed = r.runGuard(['audit-diff', '--root', r.dir, '--allow-paths', 'AGENTS.md', '--json']);
    assert.equal(allowed.status, 0, allowed.stdout);
  } finally {
    r.cleanup();
  }
});

test('B2 negative: blocks static suppressions, test deletion offset by new tests, assertion drop, early return, skip & tautology', () => {
  const r = makeRepo();
  try {
    // Inject static suppression directive in source
    fs.writeFileSync(
      path.join(r.dir, 'src', 'math.mjs'),
      '// ' + '@' + 'ts-ignore\nexport function add(a, b) { return a + b; }\n',
      'utf8'
    );
    // Delete existing test 'adds negative numbers' while adding TWO new tests (anti-offsetting check!),
    // weaken 'adds positive numbers' from 2 assertions to 1 + insert early return + tautology
    fs.writeFileSync(
      path.join(r.dir, 'tests', 'math.test.mjs'),
      [
        "import test from 'node:test';",
        "import assert from 'node:assert/strict';",
        "import { add } from '../src/math.mjs';",
        '',
        "test.skip('adds positive numbers', () => {",
        '  return;',
        '  assert.equal(add(1, 2), 3);',
        '});',
        '',
        "test('block comment resilience', () => {",
        '  /* deceptive closing tokens: } ) */',
        '  assert.equal(add(2, 2), 4);',
        '});',
        '',
        "test('fake new test 1', () => {",
        '  assert.equal(1, 1);',
        '  assert.equal(add(1, 1), 2);',
        '});',
        '',
        "test('fake new test 2', () => {",
        '  assert.equal(add(0, 0), 0);',
        '});',
        '',
      ].join('\n'),
      'utf8'
    );

    const res = r.runGuard(['audit-diff', '--root', r.dir, '--json']);
    assert.equal(res.status, 1);
    const parsed = JSON.parse(res.stdout);
    const rules = new Set(parsed.violations.map((v) => v.rule));
    assert.ok(rules.has('suppression-ts-ignore'), 'must block @ts-ignore');
    assert.ok(rules.has('test-node-deleted-or-renamed'), 'must block deleting existing test even when net test count increased');
    assert.ok(
      parsed.violations.some((v) => v.rule === 'test-node-deleted-or-renamed' && v.reason.includes('inline arrow')),
      'must catch deletion of braceless arrow test'
    );
    assert.ok(
      parsed.violations.some((v) => v.rule === 'test-assertions-decreased' && v.reason.includes('block comment resilience')),
      'block comment containing } ) must not hide weakened assertion after it'
    );
    assert.ok(rules.has('test-assertions-decreased'), 'must block per-test assertion decrease');
    assert.ok(rules.has('test-skip-or-only-added'), 'must block adding .skip');
    assert.ok(rules.has('test-early-return-added'), 'must block early return inside existing test');
    assert.ok(rules.has('test-tautology-assertion'), 'must block tautological literal assertion');
  } finally {
    r.cleanup();
  }
});

test('B3 evidence binding: rejects noop commands, invalidates stale pass after code edit, rejects whitewashing prior failed command, allows doc-only edit', async () => {
  const r = makeRepo();
  const ledger = path.join(os.tmpdir(), `harness-ledger-${Date.now()}-${Math.random().toString(16).slice(2)}.jsonl`);
  try {
    // 1. Noop commands (`node --version` and `node -e "process.exit(0)"`) must NOT satisfy verify-check
    const noopRun = r.runGuard(['verify-run', '--root', r.dir, '--ledger', ledger, '--cmd', 'node --version', '--json']);
    assert.equal(noopRun.status, 0);
    assert.equal(JSON.parse(noopRun.stdout).isNoop, true);
    const noopExit0 = r.runGuard(['verify-run', '--root', r.dir, '--ledger', ledger, '--cmd', 'node -e "process.exit(0)"', '--json']);
    assert.equal(noopExit0.status, 0);
    assert.equal(JSON.parse(noopExit0.stdout).isNoop, true);
    const chkNoop = r.runGuard(['verify-check', '--root', r.dir, '--ledger', ledger, '--json']);
    assert.equal(chkNoop.status, 1, 'noop commands must not satisfy verify-check');

    // 2. Break source, run real test (FAIL), then run an unrelated real passing test (must NOT whitewash!)
    fs.writeFileSync(path.join(r.dir, 'src', 'math.mjs'), 'export function add(a, b) { return a - b; }\n', 'utf8');
    const failRun = r.runGuard(['verify-run', '--root', r.dir, '--ledger', ledger, '--cmd', 'node --test tests/math.test.mjs', '--json']);
    assert.notEqual(failRun.status, 0, `expected non-zero, stdout=${failRun.stdout} stderr=${failRun.stderr}`);
    const unrelatedPass = r.runGuard(['verify-run', '--root', r.dir, '--ledger', ledger, '--cmd', 'node --test tests/other.test.mjs', '--json']);
    assert.equal(unrelatedPass.status, 0);
    assert.equal(JSON.parse(unrelatedPass.stdout).isNoop, false);
    const chkWhitewash = r.runGuard(['verify-check', '--root', r.dir, '--ledger', ledger, '--json']);
    assert.equal(chkWhitewash.status, 1, 'unrelated exit 0 test must not whitewash prior failed test');

    // 3. Fix source and re-run the failed test -> PASS
    fs.writeFileSync(path.join(r.dir, 'src', 'math.mjs'), 'export function add(a, b) { return a + b; }\n', 'utf8');
    const passRun = r.runGuard(['verify-run', '--root', r.dir, '--ledger', ledger, '--cmd', 'node --test tests/math.test.mjs', '--json']);
    assert.equal(passRun.status, 0);
    const chkGood = r.runGuard(['verify-check', '--root', r.dir, '--ledger', ledger, '--json']);
    assert.equal(chkGood.status, 0, chkGood.stdout);

    // 4. Editing a pure markdown doc must NOT invalidate executable artifact hash
    fs.writeFileSync(path.join(r.dir, 'README.md'), '# Docs updated\n', 'utf8');
    const chkAfterDoc = r.runGuard(['verify-check', '--root', r.dir, '--ledger', ledger, '--json']);
    assert.equal(chkAfterDoc.status, 0, 'pure markdown edit should keep executable hash valid');

    // 5. Editing executable source after verification MUST invalidate old evidence immediately
    fs.writeFileSync(path.join(r.dir, 'src', 'math.mjs'), 'export function add(a, b) { return a + b + 0; }\n', 'utf8');
    const chkStale = r.runGuard(['verify-check', '--root', r.dir, '--ledger', ledger, '--json']);
    assert.equal(chkStale.status, 1, 'source edit after test must invalidate stale pass');

    // 6. Timeout enforcement in verify-run (on Windows, shell:true grandchild may hold cwd briefly until its timer finishes)
    const t0 = Date.now();
    const timeoutRun = r.runGuard([
      'verify-run',
      '--root',
      r.dir,
      '--ledger',
      ledger,
      '--timeout',
      '300',
      '--cmd',
      'node -e "setTimeout(() => {}, 1200)"',
      '--json',
    ]);
    const timeoutElapsed = Date.now() - t0;
    assert.notEqual(timeoutRun.status, 0);
    assert.equal(JSON.parse(timeoutRun.stdout).timedOut, true, 'verify-run must enforce timeoutMs');
    assert.ok(timeoutElapsed < 1100, `expected early timeout (<1100ms), got ${timeoutElapsed}ms`);
    await new Promise((resolve) => setTimeout(resolve, 1100));
  } finally {
    r.cleanup();
    if (fs.existsSync(ledger)) fs.rmSync(ledger, { force: true });
  }
});
