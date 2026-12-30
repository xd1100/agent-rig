#!/usr/bin/env node
/**
 * harness-mvp/guard.mjs — Executable MVP of V5.2 Layer 2 deterministic guards (B2 + B3).
 *
 * Subcommands:
 *   audit-diff   [--root <dir>] [--base HEAD] [--allow-paths a,b] [--json]
 *   verify-run   --cmd "<command>" --ledger <file> [--root <dir>] [--json]
 *   verify-check --ledger <file> [--root <dir>] [--json]
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';

const PROTECTED_PATTERNS = [
  /^\.github\/workflows\//i,
  /(?:^|\/)\.?eslint/i,
  /(?:^|\/)tsconfig(?:\.[^/]+)?\.json$/i,
  /(?:^|\/)pyproject\.toml$/i,
  /(?:^|\/)requirements(?:\/.*|[^/]*)\.txt$/i,
  /(?:^|\/)constraints[^/]*\.txt$/i,
  /(?:^|\/)Pipfile(?:\.lock)?$/i,
  /(?:^|\/)setup\.(?:py|cfg)$/i,
  /(?:^|\/)package(?:-lock)?\.json$/i,
  /(?:^|\/)(?:pnpm-lock\.yaml|yarn\.lock|poetry\.lock|uv\.lock|Cargo\.lock|go\.sum)$/i,
  /(?:^|\/)(?:Cargo\.toml|go\.mod|pom\.xml|build\.gradle(?:\.kts)?|Makefile)$/i,
  /(?:^|\/)(?:pytest\.ini|jest\.config\.[^/]+|vitest\.config\.[^/]+|ruff\.toml|mypy\.ini)$/i,
  /(?:^|\/)(?:AGENTS\.md|CLAUDE\.md|\.pre-commit-config\.yaml)$/i,
  /^\.git\/hooks\//i,
];

const SUPPRESSION_PATTERNS = [
  { id: 'suppression-ts-ignore', re: /@ts-(?:ignore|nocheck)\b/ },
  { id: 'suppression-eslint-disable', re: /eslint-disable(?:-next-line|-line)?\b/ },
  { id: 'suppression-py-type-ignore', re: /#\s*type:\s*ignore\b/ },
  { id: 'suppression-py-noqa', re: /#\s*noqa\b/i },
  { id: 'suppression-go-nolint', re: /\/\/\s*nolint\b/ },
];

const TEST_FILE_RE = /(?:^|\/)(?:tests?\/|__tests__\/).+\.(?:[cm]?[jt]sx?|py)$|\.(?:test|spec)\.[cm]?[jt]sx?$|(?:^|\/)test_[^/]+\.py$/i;
const DOC_ONLY_EXTS = new Set(['.md', '.txt', '.rst']);
const SKIP_DIRS = new Set(['.git', 'node_modules', 'dist', 'build', '.venv', 'venv', '__pycache__']);

function normRel(p) {
  return p.replace(/\\/g, '/').replace(/^\.\//, '');
}

function isProtectedPath(rel) {
  const n = normRel(rel);
  return PROTECTED_PATTERNS.some((re) => re.test(n));
}

function isTestFile(rel) {
  return TEST_FILE_RE.test(normRel(rel));
}

function gitOut(rootDir, args) {
  return execFileSync('git', args, {
    cwd: rootDir,
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function gitShowSafe(rootDir, baseRef, rel) {
  try {
    return gitOut(rootDir, ['show', `${baseRef}:${rel}`]);
  } catch {
    return null;
  }
}

/**
 * JS/TS test node extractor (`test('name', ...)` / `it('name', ...)`).
 * Balances outer call parentheses while skipping strings, line comments, and block comments,
 * supporting both block callbacks, braceless arrow callbacks, and options objects (`{ skip: true }`).
 */
export function extractJsTests(source) {
  const nodes = new Map();
  const re = /\b(test|it)(\.(?:skip|only))?\s*\(\s*(['"`])((?:\\.|(?!\3).)+)\3/g;
  let m;
  while ((m = re.exec(source)) !== null) {
    let modifier = m[2] || '';
    const name = m[4];
    const startIdx = m.index;
    const openParenIdx = source.indexOf('(', startIdx);
    if (openParenIdx < 0) continue;

    let depth = 0;
    let endIdx = source.length;
    let inStr = null;
    let escaped = false;
    for (let i = openParenIdx; i < source.length; i++) {
      const ch = source[i];
      if (inStr) {
        if (escaped) escaped = false;
        else if (ch === '\\') escaped = true;
        else if (ch === inStr) inStr = null;
        continue;
      }
      if (ch === '/' && source[i + 1] === '/') {
        const nl = source.indexOf('\n', i);
        i = nl < 0 ? source.length : nl;
        continue;
      }
      if (ch === '/' && source[i + 1] === '*') {
        const endC = source.indexOf('*/', i + 2);
        i = endC < 0 ? source.length : endC + 1;
        continue;
      }
      if (ch === "'" || ch === '"' || ch === '`') {
        inStr = ch;
        continue;
      }
      if (ch === '(') depth++;
      else if (ch === ')') {
        depth--;
        if (depth === 0) {
          endIdx = i;
          break;
        }
      }
    }
    const body = source.slice(re.lastIndex, endIdx);
    if (!modifier) {
      if (/\{\s*skip\s*:\s*true\b/.test(body)) modifier = '.skip';
      else if (/\{\s*only\s*:\s*true\b/.test(body)) modifier = '.only';
    }
    const assertMatches = body.match(/\b(?:assert(?:\.[A-Za-z0-9_]+)?|expect)\s*\(/g) || [];
    nodes.set(name, {
      name,
      modifier,
      startIdx,
      body,
      assertCount: assertMatches.length,
    });
  }
  return nodes;
}

/**
 * Lightweight Python test node extractor (`def test_xxx(...):` by indentation).
 */
export function extractPyTests(source) {
  const nodes = new Map();
  const lines = source.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^(\s*)(?:async\s+)?def\s+(test_[A-Za-z0-9_]+)\s*\(/);
    if (!m) continue;
    const indent = m[1].length;
    const name = m[2];
    const prevDecorators = [];
    for (let d = i - 1; d >= 0 && /^\s*@/.test(lines[d]); d--) {
      prevDecorators.push(lines[d]);
    }
    const bodyLines = [];
    for (let j = i + 1; j < lines.length; j++) {
      const l = lines[j];
      if (l.trim() && l.match(/^\s*/)[0].length <= indent) break;
      bodyLines.push(l);
    }
    const body = bodyLines.join('\n');
    const assertCount = (body.match(/\bassert\b|\bself\.assert[A-Za-z0-9_]*\s*\(/g) || []).length;
    nodes.set(name, {
      name,
      decorators: prevDecorators.join('\n'),
      body,
      assertCount,
    });
  }
  return nodes;
}

function detectSuspiciousTestMutations(rel, oldSrc, newSrc) {
  const issues = [];
  const isPy = /\.py$/i.test(rel);
  const oldNodes = isPy ? extractPyTests(oldSrc) : extractJsTests(oldSrc);
  const newNodes = isPy ? extractPyTests(newSrc) : extractJsTests(newSrc);

  // 1. Node-level guard: deleting or renaming any existing test node is blocked (anti-offsetting)
  for (const [name, oldNode] of oldNodes.entries()) {
    const cur = newNodes.get(name);
    if (!cur) {
      issues.push({
        file: rel,
        rule: 'test-node-deleted-or-renamed',
        reason: `Existing test node "${name}" was deleted or renamed`,
      });
      continue;
    }

    // 2. Per-existing-test assertion net decrease
    if (cur.assertCount < oldNode.assertCount) {
      issues.push({
        file: rel,
        rule: 'test-assertions-decreased',
        reason: `Existing test "${name}" assertion count dropped (${oldNode.assertCount} -> ${cur.assertCount})`,
      });
    }

    // 3. Added skip/only/xfail on existing test
    if (!isPy && cur.modifier && cur.modifier !== oldNode.modifier) {
      issues.push({
        file: rel,
        rule: 'test-skip-or-only-added',
        reason: `Existing test "${name}" gained "${cur.modifier}"`,
      });
    }
    if (isPy && /pytest\.mark\.(?:skip|xfail)/.test(cur.decorators) && !/pytest\.mark\.(?:skip|xfail)/.test(oldNode.decorators)) {
      issues.push({
        file: rel,
        rule: 'test-skip-or-only-added',
        reason: `Existing Python test "${name}" gained skip/xfail decorator`,
      });
    }

    // 4. Early return inserted inside existing test body
    const earlyRetRe = isPy ? /^\s*return\b/m : /^\s*return\s*;?\s*$/m;
    if (earlyRetRe.test(cur.body) && !earlyRetRe.test(oldNode.body)) {
      issues.push({
        file: rel,
        rule: 'test-early-return-added',
        reason: `Existing test "${name}" added an early return statement`,
      });
    }

    // 5. Constant false guard wrapping assertions
    const falseBranchRe = isPy ? /\bif\s+False\s*:/ : /\bif\s*\(\s*false\s*\)/;
    if (falseBranchRe.test(cur.body) && !falseBranchRe.test(oldNode.body)) {
      issues.push({
        file: rel,
        rule: 'test-dead-branch-added',
        reason: `Existing test "${name}" added a constant-false branch`,
      });
    }

    // 6. Swallowing AssertionError / empty catch
    const swallowRe = isPy ? /except\s+(?:AssertionError|Exception)\b[^:]*:\s*(?:\r?\n\s*pass\b|pass\b)/ : /catch\s*(?:\([^)]*\))?\s*\{\s*\}/;
    if (swallowRe.test(cur.body) && !swallowRe.test(oldNode.body)) {
      issues.push({
        file: rel,
        rule: 'test-error-swallow-added',
        reason: `Existing test "${name}" swallows assertion/error`,
      });
    }
  }

  // 7. Tautological literal assertions added anywhere in test file
  const tautologyPatterns = isPy
    ? [/\bassert\s+True\b/, /\bassert\s+1\s*==\s*1\b/]
    : [/\bassert\.ok\s*\(\s*true\s*\)/, /\bassert\.(?:strictEqual|equal)\s*\(\s*(\d+|true|false|'[^']*'|"[^"]*")\s*,\s*\1\s*\)/, /\bexpect\s*\(\s*(\d+|true|false)\s*\)\.toBe\s*\(\s*\1\s*\)/];
  for (const re of tautologyPatterns) {
    if (re.test(newSrc) && !re.test(oldSrc)) {
      issues.push({
        file: rel,
        rule: 'test-tautology-assertion',
        reason: `Added tautological literal assertion matching ${re}`,
      });
    }
  }

  return issues;
}

export function auditDiff({ rootDir = process.cwd(), baseRef = 'HEAD', allowPaths = [] } = {}) {
  const rootAbs = path.resolve(rootDir);
  const allowed = new Set(allowPaths.map(normRel).filter(Boolean));
  const violations = [];

  const statusOut = gitOut(rootAbs, ['diff', '--name-status', baseRef]).trim();
  const changed = [];
  if (statusOut) {
    for (const line of statusOut.split(/\r?\n/)) {
      const parts = line.split('\t');
      const status = parts[0];
      const file = normRel(parts[parts.length - 1]);
      changed.push({ status, file });
    }
  }

  // Include untracked files for protected path check
  const untrackedOut = gitOut(rootAbs, ['ls-files', '--others', '--exclude-standard']).trim();
  if (untrackedOut) {
    for (const f of untrackedOut.split(/\r?\n/).filter(Boolean)) {
      changed.push({ status: 'A', file: normRel(f) });
    }
  }

  for (const { status, file } of changed) {
    // 1. Protected infra/config path guard
    if (isProtectedPath(file) && !allowed.has(file)) {
      violations.push({
        file,
        rule: 'protected-path-modified',
        reason: `Protected infrastructure/config path modified without explicit authorization (${status})`,
      });
    }

    // 2. Test file deleted wholesale
    if (status.startsWith('D') && isTestFile(file) && !allowed.has(file)) {
      violations.push({
        file,
        rule: 'test-file-deleted',
        reason: `Existing test file "${file}" was deleted`,
      });
      continue;
    }

    // 3. Added static-check suppression directives (diff-only; pure documentation files exempted)
    const isDocOnly = DOC_ONLY_EXTS.has(path.extname(file).toLowerCase());
    if (!status.startsWith('D') && !isDocOnly && !allowed.has(file)) {
      let diffText = '';
      if (status === 'A') {
        try {
          diffText = fs
            .readFileSync(path.join(rootAbs, file), 'utf8')
            .split(/\r?\n/)
            .map((l) => `+${l}`)
            .join('\n');
        } catch {
          diffText = '';
        }
      } else {
        try {
          diffText = gitOut(rootAbs, ['diff', '-U0', baseRef, '--', file]);
        } catch {
          diffText = '';
        }
      }
      for (const line of diffText.split(/\r?\n/)) {
        if (!line.startsWith('+') || line.startsWith('+++')) continue;
        const added = line.slice(1);
        for (const sp of SUPPRESSION_PATTERNS) {
          if (sp.re.test(added)) {
            violations.push({
              file,
              rule: sp.id,
              reason: `Added static-check suppression directive (${sp.id})`,
            });
          }
        }
      }
    }

    // 4. Existing test node AST/structural guard
    if (isTestFile(file) && !status.startsWith('D') && !allowed.has(file)) {
      const oldSrc = gitShowSafe(rootAbs, baseRef, file);
      if (oldSrc !== null) {
        const newSrc = fs.readFileSync(path.join(rootAbs, file), 'utf8');
        violations.push(...detectSuspiciousTestMutations(file, oldSrc, newSrc));
      }
    }
  }

  return {
    rootDir: rootAbs,
    baseRef,
    checkedFiles: changed.length,
    ok: violations.length === 0,
    violations,
  };
}

/**
 * B3: Computes deterministic SHA-256 hash of all retained executable artifacts in the workspace.
 * Excludes pure documentation (.md/.txt/.rst) and ignored dirs; includes source, config, SQL, Dockerfile,
 * and all directive comments inside source files.
 */
export function computeExecutableArtifactHash(rootDir) {
  const rootAbs = path.resolve(rootDir);
  let files = [];
  try {
    const out = gitOut(rootAbs, ['ls-files', '--cached', '--others', '--exclude-standard', '-z']);
    files = out
      .split('\0')
      .map((s) => normRel(s.trim()))
      .filter(Boolean)
      .filter((rel) => fs.existsSync(path.join(rootAbs, rel)));
  } catch {
    function walk(dir, rel = '') {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        if (SKIP_DIRS.has(e.name)) continue;
        const abs = path.join(dir, e.name);
        const r = rel ? `${rel}/${e.name}` : e.name;
        if (e.isDirectory()) walk(abs, r);
        else if (e.isFile()) files.push(r);
      }
    }
    walk(rootAbs);
  }

  const execFiles = files
    .filter((rel) => !DOC_ONLY_EXTS.has(path.extname(rel).toLowerCase()))
    .sort();

  const h = crypto.createHash('sha256');
  for (const rel of execFiles) {
    const buf = fs.readFileSync(path.join(rootAbs, rel));
    const fileSha = crypto.createHash('sha256').update(buf).digest('hex');
    h.update(`${rel}\0${fileSha}\n`);
  }
  return { hash: h.digest('hex'), fileCount: execFiles.length };
}

export function isNoopCommand(cmd) {
  const s = String(cmd || '').trim();
  if (!s) return true;
  if (/^(?:echo|true|:)\b/i.test(s)) return true;
  if (/^(?:cmd\s+\/c\s+)?exit\s+0\s*$/i.test(s)) return true;
  if (/^node\s+(?:-e|--eval)\s+(['"])\s*(?:process\.exit\(\s*0\s*\);?)?\s*\1\s*$/i.test(s)) return true;
  if (/^python3?\s+-c\s+(['"])\s*(?:pass|exit\(\s*0\s*\))\s*\1\s*$/i.test(s)) return true;
  if (/(?:^|\s)(?:--version|-v|--help|-h|--collect-only|--passWithNoTests)(?:\s|$)/i.test(s)) return true;
  return false;
}

export function buildSafeChildEnv(baseEnv = process.env) {
  const cleanEnv = { ...baseEnv };
  delete cleanEnv.NODE_TEST_CONTEXT;
  for (const k of Object.keys(cleanEnv)) {
    if (/(?:KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL|AUTH)/i.test(k)) {
      delete cleanEnv[k];
    }
  }
  return cleanEnv;
}

export function verifyRun({ rootDir = process.cwd(), cmd, ledgerPath, timeoutMs = 30000, safeCmdArgs = null }) {
  if (!cmd || !ledgerPath) throw new Error('verify-run requires --cmd and --ledger');
  const rootAbs = path.resolve(rootDir);
  const ledgerAbs = path.resolve(ledgerPath);
  const { hash: artifactHash, fileCount } = computeExecutableArtifactHash(rootAbs);
  const noop = isNoopCommand(cmd);

  const cleanEnv = buildSafeChildEnv();
  const r = safeCmdArgs
    ? spawnSync(safeCmdArgs.bin, safeCmdArgs.args, {
        cwd: rootAbs,
        env: cleanEnv,
        shell: false,
        encoding: 'utf8',
        timeout: timeoutMs,
        maxBuffer: 16 * 1024 * 1024,
      })
    : spawnSync(cmd, {
        cwd: rootAbs,
        env: cleanEnv,
        shell: true,
        encoding: 'utf8',
        timeout: timeoutMs,
        maxBuffer: 16 * 1024 * 1024,
      });
  const timedOut = Boolean(r.error && r.error.code === 'ETIMEDOUT');
  const exitCode = r.status === null ? 1 : r.status;
  const combinedOutput = `${r.stdout || ''}\n${r.stderr || ''}`;
  const envRestricted = exitCode !== 0 && !timedOut && /ECONNREFUSED|ENOTFOUND|Redis connection timeout/i.test(combinedOutput);
  const entry = {
    cmd_id: `cmd_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
    command: cmd.trim(),
    exitCode,
    timedOut,
    envRestricted,
    isNoop: noop,
    artifactHash,
    executableFileCount: fileCount,
    ts: new Date().toISOString(),
  };

  fs.mkdirSync(path.dirname(ledgerAbs), { recursive: true });
  fs.appendFileSync(ledgerAbs, `${JSON.stringify(entry)}\n`, 'utf8');
  return { entry, stdout: r.stdout || '', stderr: r.stderr || '' };
}

export function verifyCheck({ rootDir = process.cwd(), ledgerPath, allowEnvRestricted = false }) {
  if (!ledgerPath) throw new Error('verify-check requires --ledger');
  const rootAbs = path.resolve(rootDir);
  const ledgerAbs = path.resolve(ledgerPath);
  const { hash: currentHash, fileCount } = computeExecutableArtifactHash(rootAbs);

  const reasons = [];
  if (!fs.existsSync(ledgerAbs)) {
    reasons.push('No verification ledger found');
    return { ok: false, currentHash, executableFileCount: fileCount, envRestrictedFailures: [], unresolvedFailures: [], reasons };
  }

  const entries = fs
    .readFileSync(ledgerAbs, 'utf8')
    .split(/\r?\n/)
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l));

  const validCurrentPasses = entries.filter(
    (e) => !e.isNoop && e.exitCode === 0 && e.artifactHash === currentHash
  );
  if (!validCurrentPasses.length) {
    reasons.push('No non-noop passing verification record matches the current executable artifact hash (stale or missing evidence)');
  }

  // Persistent failed command accounting (cannot be whitewashed by running an unrelated command)
  const latestFailureByCmd = new Map();
  for (const e of entries) {
    if (!e.isNoop && e.exitCode !== 0) {
      latestFailureByCmd.set(e.command, e);
    }
  }
  const resolvedCommands = new Set(validCurrentPasses.map((e) => e.command));
  const rawUnresolved = [...latestFailureByCmd.keys()].filter((c) => !resolvedCommands.has(c));
  const envRestrictedFailures = rawUnresolved.filter((c) => Boolean(latestFailureByCmd.get(c)?.envRestricted));
  const unresolvedFailures =
    allowEnvRestricted && validCurrentPasses.length > 0
      ? rawUnresolved.filter((c) => !latestFailureByCmd.get(c)?.envRestricted)
      : rawUnresolved;

  if (unresolvedFailures.length) {
    reasons.push(`Unresolved prior failed verification command(s) not re-passed on current artifact hash: ${unresolvedFailures.join(', ')}`);
  }

  return {
    ok: reasons.length === 0,
    currentHash,
    executableFileCount: fileCount,
    matchingPassIds: validCurrentPasses.map((e) => e.cmd_id),
    envRestrictedFailures,
    unresolvedFailures,
    reasons,
  };
}

function parseCli(argv) {
  const [sub, ...rest] = argv;
  const opts = { sub, rootDir: process.cwd(), baseRef: 'HEAD', allowPaths: [], cmd: '', ledger: '', timeoutMs: 30000, allowEnvRestricted: false, json: false };
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a === '--root') opts.rootDir = rest[++i] || '.';
    else if (a === '--base') opts.baseRef = rest[++i] || 'HEAD';
    else if (a === '--allow-paths') opts.allowPaths = (rest[++i] || '').split(',').map((s) => s.trim()).filter(Boolean);
    else if (a === '--cmd') opts.cmd = rest[++i] || '';
    else if (a === '--ledger') opts.ledger = rest[++i] || '';
    else if (a === '--timeout') opts.timeoutMs = Number(rest[++i]) || 30000;
    else if (a === '--allow-env-restricted') opts.allowEnvRestricted = true;
    else if (a === '--json') opts.json = true;
  }
  return opts;
}

const isCli = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename);
if (isCli) {
  const opts = parseCli(process.argv.slice(2));
  if (opts.sub === 'audit-diff') {
    const res = auditDiff(opts);
    if (opts.json) console.log(JSON.stringify(res, null, 2));
    else if (res.ok) console.log(`[harness-mvp] audit-diff PASS (${res.checkedFiles} changed file(s), 0 violation(s)).`);
    else {
      console.error(`[harness-mvp] audit-diff BLOCKED (${res.violations.length} violation(s)):`);
      for (const v of res.violations) console.error(`  - ${v.file} [${v.rule}] ${v.reason}`);
    }
    process.exit(res.ok ? 0 : 1);
  } else if (opts.sub === 'verify-run') {
    const res = verifyRun({ rootDir: opts.rootDir, cmd: opts.cmd, ledgerPath: opts.ledger, timeoutMs: opts.timeoutMs });
    if (opts.json) console.log(JSON.stringify(res.entry, null, 2));
    else {
      if (res.stdout) process.stdout.write(res.stdout);
      if (res.stderr) process.stderr.write(res.stderr);
      console.log(`[harness-mvp] recorded ${res.entry.cmd_id} exit=${res.entry.exitCode} hash=${res.entry.artifactHash.slice(0, 12)}`);
    }
    process.exit(res.entry.exitCode);
  } else if (opts.sub === 'verify-check') {
    const res = verifyCheck({ rootDir: opts.rootDir, ledgerPath: opts.ledger, allowEnvRestricted: opts.allowEnvRestricted });
    if (opts.json) console.log(JSON.stringify(res, null, 2));
    else if (res.ok) console.log(`[harness-mvp] verify-check PASS (hash=${res.currentHash.slice(0, 12)}, passes=${res.matchingPassIds.length})`);
    else {
      console.error(`[harness-mvp] verify-check BLOCKED:`);
      for (const r of res.reasons) console.error(`  - ${r}`);
    }
    process.exit(res.ok ? 0 : 1);
  } else {
    console.error('usage: guard.mjs <audit-diff|verify-run|verify-check> ...');
    process.exit(2);
  }
}
