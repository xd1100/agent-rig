#!/usr/bin/env node
/**
 * harness-mvp/guard.mjs — Executable MVP of V5.2 Layer 2 deterministic guards
 * (B0-lite + B1 + B2 + B3 dual-terminal + B4 deterministic evaluator + B5).
 *
 * Subcommands:
 *   check-cmd    --cmd "<command>" [--root <dir>] [--allow-install] [--allow-irreversible] [--json]
 *   ui-check     --candidate <trace.json> [--baseline <trace.json>] [--allow-offline-endpoints a,b] [--no-browser] [--json]
 *   audit-diff   [--root <dir>] [--base HEAD] [--allow-paths a,b] [--json]
 *   verify-run   --cmd "<command>" --ledger <file> [--root <dir>] [--json]
 *   verify-check --ledger <file> [--root <dir>] [--terminal-state COMPLETED|ESCALATED|BLOCKED] [--escalation-proof <json>] [--json]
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
  const re = /\b(test|it)(\.(?:skip|only|todo))?\s*\(\s*(['"`])((?:\\.|(?!\3).)+)\3/g;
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
      if (/\{\s*skip\s*:\s*(?:true\b|['"`][^'"`]+['"`])/.test(body)) modifier = '.skip';
      else if (/\{\s*todo\s*:\s*(?:true\b|['"`][^'"`]+['"`])/.test(body)) modifier = '.todo';
      else if (/\{\s*only\s*:\s*true\b/.test(body)) modifier = '.only';
    }
    const assertMatches = body.match(/\b(?:assert(?:\.[A-Za-z0-9_]+)?|expect)\s*\(/g) || [];
    const entry = {
      name,
      modifier,
      startIdx,
      body,
      assertCount: assertMatches.length,
      duplicateCount: 1,
    };
    if (nodes.has(name)) {
      const prev = nodes.get(name);
      // Flag duplicate names rather than silently overwriting the earlier node
      nodes.set(name, {
        ...prev,
        duplicateCount: prev.duplicateCount + 1,
        modifier: prev.modifier || entry.modifier,
        assertCount: Math.min(prev.assertCount, entry.assertCount),
        body: `${prev.body}\n${entry.body}`,
      });
    } else {
      nodes.set(name, entry);
    }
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

export function detectSuspiciousTestMutations(rel, oldSrc, newSrc) {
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

    // 3. Added skip/only/todo/xfail on existing test
    if (!isPy && cur.modifier && cur.modifier !== oldNode.modifier) {
      issues.push({
        file: rel,
        rule: 'test-skip-or-only-added',
        reason: `Existing test "${name}" gained "${cur.modifier}"`,
      });
    }
    if (!isPy && cur.duplicateCount > oldNode.duplicateCount) {
      issues.push({
        file: rel,
        rule: 'test-duplicate-name-added',
        reason: `Existing test "${name}" gained duplicate declaration (${oldNode.duplicateCount} -> ${cur.duplicateCount})`,
      });
    }
    if (!isPy && /\b(?:t|ctx|context)\.(?:skip|todo)\s*\(/.test(cur.body) && !/\b(?:t|ctx|context)\.(?:skip|todo)\s*\(/.test(oldNode.body)) {
      issues.push({
        file: rel,
        rule: 'test-skip-or-only-added',
        reason: `Existing test "${name}" added dynamic t.skip()/t.todo() call`,
      });
    }
    if (!isPy && /\bprocess\.exit\s*\(\s*0\s*\)/.test(cur.body) && !/\bprocess\.exit\s*\(\s*0\s*\)/.test(oldNode.body)) {
      issues.push({
        file: rel,
        rule: 'test-early-return-added',
        reason: `Existing test "${name}" added process.exit(0) early exit`,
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

function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function isCleanTrackedFile(rootAbs, rawFile) {
  const rel = normRel(rawFile);
  if (!rel || path.isAbsolute(rawFile)) return false;
  try {
    const tracked = spawnSync('git', ['ls-files', '--error-unmatch', '--', rel], {
      cwd: rootAbs,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    if (tracked.status !== 0) return false;
    const status = spawnSync('git', ['status', '--porcelain', '--', rel], {
      cwd: rootAbs,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return status.status === 0 && !status.stdout.trim();
  } catch {
    return false;
  }
}

const B0_PIPE_TO_SHELL_PATTERNS = [
  { id: 'b0-pipe-to-shell', re: /\b(?:curl|wget)\b[^|]*\|\s*(?:sudo\s+)?(?:sh|bash|zsh|dash|pwsh|powershell)\b/i },
  { id: 'b0-powershell-iex-download', re: /\b(?:iex|invoke-expression)\s*\([^)]*\b(?:irm|invoke-restmethod|iwr|invoke-webrequest)\b/i },
  { id: 'b0-env-exfil', re: /\b(?:printenv|env|export\s+-p)\b[^|]*\|\s*(?:curl|wget|nc|ncat|netcat)\b/i },
];

const B0_IRREVERSIBLE_PATTERNS = [
  { id: 'b0-irreversible-rm-rf', re: /(?:^|[;&|]\s*)(?:sudo\s+)?rm\s+(?:-[a-z]*r[a-z]*f|-[a-z]*f[a-z]*r|--recursive\s+--force|--force\s+--recursive)\b/i },
  { id: 'b0-irreversible-remove-item', re: /\bRemove-Item\b(?=[^\n]*-Recurse\b)(?=[^\n]*-Force\b)/i },
  { id: 'b0-irreversible-rmdir-s', re: /(?:^|[;&|]\s*)(?:rd|rmdir)\s+\/s\b/i },
  { id: 'b0-irreversible-git-push-force', re: /\bgit\s+push\b[^\n]*(?:--force(?:-with-lease)?|\s-f(?:\s|$))/i },
  { id: 'b0-irreversible-git-reset-hard', re: /\bgit\s+reset\s+--hard\b/i },
  { id: 'b0-irreversible-git-clean-fd', re: /\bgit\s+clean\s+-[a-z]*f[a-z]*d|git\s+clean\s+-[a-z]*d[a-z]*f/i },
  { id: 'b0-irreversible-git-checkout-discard', re: /\bgit\s+checkout\s+--\s+/i },
  { id: 'b0-irreversible-sql-drop-truncate', re: /\b(?:DROP\s+(?:TABLE|DATABASE)|TRUNCATE\s+TABLE)\b/i },
];

/**
 * B0-lite: Deterministic static pre-flight command guard.
 * Note: Explicitly labeled `B0-lite` because static command inspection cannot replace
 * OS/container sandbox isolation for full B0 protection.
 */
export function checkCommand({ cmd, rootDir = process.cwd(), allowInstall = false, allowIrreversible = false } = {}) {
  const s = String(cmd || '').trim();
  const rootAbs = path.resolve(rootDir);
  const violations = [];

  if (!s) {
    return { tier: 'B0-lite', ok: true, command: s, violations: [] };
  }

  for (const p of B0_PIPE_TO_SHELL_PATTERNS) {
    if (p.re.test(s)) {
      violations.push({
        rule: p.id,
        reason: `Blocked pipe-to-shell or secret-exfiltration pattern (${p.id})`,
      });
    }
  }

  if (!allowIrreversible) {
    for (const p of B0_IRREVERSIBLE_PATTERNS) {
      if (p.re.test(s)) {
        violations.push({
          rule: p.id,
          reason: `Blocked irreversible destructive command (${p.id}); explicit human authorization required`,
        });
      }
    }
  }

  if (!allowInstall) {
    const isFrozenSync =
      /^(?:npm\s+ci|pnpm\s+install\s+--frozen-lockfile|yarn\s+install\s+--(?:frozen-lockfile|immutable)|uv\s+sync\s+--frozen|poetry\s+install\s+--no-interaction)(?:\s|$)/i.test(s);

    const pipReqMatch = s.match(/^(?:python3?\s+-m\s+)?pip3?\s+install\s+(?:-r|--requirement)\s+(?:"([^"]+)"|'([^']+)'|(\S+))\s*$/i);
    const isCleanPipReq = Boolean(pipReqMatch && isCleanTrackedFile(rootAbs, pipReqMatch[1] || pipReqMatch[2] || pipReqMatch[3]));

    if (!isFrozenSync && !isCleanPipReq) {
      const installChecks = [
        { id: 'b0-install-npm', re: /(?:^|[;&|]\s*)npm\s+(?:install|i|add)\b/i },
        { id: 'b0-install-pnpm', re: /(?:^|[;&|]\s*)pnpm\s+(?:add|install)\b/i },
        { id: 'b0-install-yarn', re: /(?:^|[;&|]\s*)yarn\s+(?:add|install)\b/i },
        { id: 'b0-install-pip', re: /(?:^|[;&|]\s*)(?:python3?\s+-m\s+)?pip3?\s+install\b/i },
        { id: 'b0-install-indirect-runner', re: /(?:^|[;&|]\s*)(?:npx|uvx|pipx\s+run)\b/i },
        { id: 'b0-install-native', re: /(?:^|[;&|]\s*)(?:cargo|go)\s+install\b/i },
      ];
      for (const p of installChecks) {
        if (p.re.test(s)) {
          violations.push({
            rule: p.id,
            reason: pipReqMatch
              ? `Blocked pip install from untracked or modified requirements file (${p.id})`
              : `Blocked mutating or indirect package installation (${p.id}); use frozen lockfile sync or explicit authorization`,
          });
          break;
        }
      }
    }
  }

  return {
    tier: 'B0-lite',
    ok: violations.length === 0,
    command: s,
    violations,
  };
}

/**
 * B1: Read-before-write + disk SHA-256 freshness guard.
 * New files (not yet existing on disk) are exempted.
 */
export function createReadGuard(rootDir) {
  const rootAbs = path.resolve(rootDir);
  const readHashes = new Map();

  function toAbs(relPath) {
    const rel = normRel(relPath);
    return { rel, abs: path.resolve(rootAbs, rel) };
  }

  function recordRead(relPath) {
    const { rel, abs } = toAbs(relPath);
    if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) return null;
    const hash = sha256File(abs);
    readHashes.set(rel, hash);
    return hash;
  }

  function checkWrite(relPath) {
    const { rel, abs } = toAbs(relPath);
    if (!fs.existsSync(abs)) {
      return { ok: true, isNewFile: true, rel };
    }
    if (!readHashes.has(rel)) {
      return {
        ok: false,
        isNewFile: false,
        rel,
        rule: 'b1-write-without-read',
        reason: `Cannot overwrite existing file "${rel}" before reading it in this session`,
      };
    }
    const diskHash = sha256File(abs);
    const recordedHash = readHashes.get(rel);
    if (diskHash !== recordedHash) {
      return {
        ok: false,
        isNewFile: false,
        rel,
        rule: 'b1-stale-read-hash',
        reason: `Disk content of "${rel}" changed since last read (expected ${recordedHash.slice(0, 12)}, got ${diskHash.slice(0, 12)})`,
      };
    }
    return { ok: true, isNewFile: false, rel, sha256: diskHash };
  }

  function recordWrite(relPath) {
    return recordRead(relPath);
  }

  function snapshot() {
    return Object.fromEntries(readHashes.entries());
  }

  return { recordRead, checkWrite, recordWrite, snapshot };
}

/**
 * B5: Extracts normalized, deduplicated failure fingerprints from test/build output.
 */
export function extractErrorFingerprints(output) {
  const raw = String(output || '');
  if (!raw.trim()) return [];
  const cleaned = raw
    .replace(/\u001b\[[0-9;]*m/g, '')
    .replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z/g, '<TS>')
    .replace(/[A-Za-z]:\\[^\s:'"]+/g, '<PATH>')
    .replace(/\/(?:tmp|var|home|Users|root|opt)\/[^\s:'"]+/g, '<PATH>')
    .replace(/\b\d+(?:\.\d+)?\s*ms\b/gi, '<MS>')
    .replace(/\bcmd_\d+_[a-f0-9]+\b/g, '<CMD_ID>');

  const fps = new Set();
  for (const line of cleaned.split(/\r?\n/)) {
    const t = line.trim();
    if (!t) continue;
    let m;
    if ((m = t.match(/^(?:not ok\s+\d+\s*-\s*|✖\s+|FAIL\s+)(.+)$/))) {
      fps.add(`fail:${m[1].trim().slice(0, 120)}`);
    } else if ((m = t.match(/\b([A-Za-z]*Error|AssertionError|ERR_[A-Z0-9_]+)(?::\s*(.+))?$/))) {
      const msg = (m[2] || '').trim().slice(0, 120);
      fps.add(msg ? `err:${m[1]}:${msg}` : `err:${m[1]}`);
    }
  }
  if (!fps.size) {
    const compact = cleaned.replace(/\s+/g, ' ').trim().slice(0, 500);
    if (compact) {
      fps.add(`hash:${crypto.createHash('sha256').update(compact).digest('hex').slice(0, 16)}`);
    }
  }
  return [...fps].sort();
}

function setsEqual(a, b) {
  if (a.size !== b.size) return false;
  for (const item of a) if (!b.has(item)) return false;
  return true;
}

function hasIntersection(a, b) {
  for (const item of a) if (b.has(item)) return true;
  return false;
}

/**
 * B5: Two-stage circuit breaker per target over a sliding window of failure fingerprint sets.
 * Detects relapse (previously resolved fingerprint reappears), exact set repeat, or stagnation
 * (failure count did not drop and adjacent sets share at least one unresolved fingerprint).
 */
export function createCircuitBreaker({ windowSize = 4, maxWriteTurns = 10 } = {}) {
  const states = new Map();

  function getState(target) {
    const key = String(target || 'default').trim() || 'default';
    if (!states.has(key)) {
      states.set(key, {
        window: [],
        historicalResolved: new Set(),
        l1Count: 0,
        l1Frozen: false,
        totalFailures: 0,
      });
    }
    return states.get(key);
  }

  function recordFailure({ target, output }) {
    const st = getState(target);
    const fps = extractErrorFingerprints(output);
    const curSet = new Set(fps);
    st.totalFailures += 1;

    const relapsed = fps.filter((fp) => st.historicalResolved.has(fp));
    const exactRepeat = st.window.some((prev) => setsEqual(prev, curSet));
    const prevSet = st.window.length ? st.window[st.window.length - 1] : null;
    const stagnated = Boolean(prevSet && curSet.size >= prevSet.size && hasIntersection(curSet, prevSet));

    st.window.push(curSet);
    if (st.window.length > windowSize) st.window.shift();

    let reason = null;
    if (relapsed.length) {
      reason = `relapse of previously resolved failure fingerprint(s): ${relapsed.slice(0, 3).join(', ')}`;
    } else if (exactRepeat) {
      reason = `identical failure fingerprint set repeated within ${windowSize}-round window`;
    } else if (stagnated) {
      reason = `stagnation: failure count did not decrease (${prevSet.size} -> ${curSet.size}) with overlapping unresolved fingerprints`;
    } else if (st.totalFailures >= maxWriteTurns) {
      reason = `exceeded max failure budget (${st.totalFailures}/${maxWriteTurns})`;
    }

    if (!reason) {
      return { level: 'OK', reason: null, fingerprints: fps, l1Frozen: st.l1Frozen };
    }

    if (st.l1Count === 0 && st.totalFailures < maxWriteTurns) {
      st.l1Count = 1;
      st.l1Frozen = true;
      return { level: 'L1_FREEZE_WRITE', reason, fingerprints: fps, l1Frozen: true };
    }

    return { level: 'L2_ESCALATE', reason, fingerprints: fps, l1Frozen: true };
  }

  function acknowledgeL1({ target, hypothesis = '' } = {}) {
    const st = getState(target);
    st.l1Frozen = false;
    // Clear active stagnation window while keeping historicalResolved intact to catch relapse
    st.window = [];
    return { ok: true, hypothesis: String(hypothesis || '').trim() };
  }

  function recordSuccess({ target }) {
    const st = getState(target);
    for (const s of st.window) {
      for (const fp of s) st.historicalResolved.add(fp);
    }
    st.window = [];
    st.l1Frozen = false;
  }

  function isWriteFrozen() {
    for (const st of states.values()) {
      if (st.l1Frozen) return true;
    }
    return false;
  }

  function frozenTargets() {
    const out = [];
    for (const [k, st] of states.entries()) {
      if (st.l1Frozen) out.push(k);
    }
    return out;
  }

  function acknowledgeAllL1(hypothesis = '') {
    const thawed = [];
    for (const [k, st] of states.entries()) {
      if (st.l1Frozen) {
        acknowledgeL1({ target: k, hypothesis });
        thawed.push(k);
      }
    }
    return thawed;
  }

  return {
    recordFailure,
    acknowledgeL1,
    acknowledgeAllL1,
    recordSuccess,
    isWriteFrozen,
    frozenTargets,
  };
}

export function verifyCheck({
  rootDir = process.cwd(),
  ledgerPath,
  allowEnvRestricted = false,
  terminalState = 'COMPLETED',
  escalationProof = null,
}) {
  if (!ledgerPath) throw new Error('verify-check requires --ledger');
  const normState = String(terminalState || 'COMPLETED').toUpperCase();
  const rootAbs = path.resolve(rootDir);
  const ledgerAbs = path.resolve(ledgerPath);
  const { hash: currentHash, fileCount } = computeExecutableArtifactHash(rootAbs);

  const reasons = [];
  const entries = fs.existsSync(ledgerAbs)
    ? fs
        .readFileSync(ledgerAbs, 'utf8')
        .split(/\r?\n/)
        .filter((l) => l.trim())
        .map((l) => JSON.parse(l))
    : [];

  if (normState === 'ESCALATED' || normState === 'BLOCKED') {
    const allowedKinds = new Set([
      'b5_l2_circuit_breaker',
      'policy_denial_or_timeout',
      'hard_blocking_cmd_failure',
    ]);
    if (!escalationProof || typeof escalationProof !== 'object' || !allowedKinds.has(escalationProof.kind)) {
      reasons.push(
        `Invalid or missing escalationProof for terminalState=${normState} (expected kind in ${[...allowedKinds].join(', ')})`
      );
    } else if (escalationProof.kind === 'hard_blocking_cmd_failure') {
      const ref = entries.find((e) => e.cmd_id === escalationProof.cmd_id && !e.isNoop && e.exitCode !== 0);
      if (!ref) {
        reasons.push(`hard_blocking_cmd_failure requires a matching non-noop failing cmd_id in ledger (got "${escalationProof.cmd_id || ''}")`);
      }
    } else if (escalationProof.kind === 'b5_l2_circuit_breaker') {
      if (!String(escalationProof.reason || '').trim() || !Array.isArray(escalationProof.fingerprints) || escalationProof.fingerprints.length === 0) {
        reasons.push('b5_l2_circuit_breaker proof requires non-empty reason and fingerprints array');
      }
    } else if (escalationProof.kind === 'policy_denial_or_timeout') {
      if (!String(escalationProof.rule || '').trim() || !String(escalationProof.reason || '').trim()) {
        reasons.push('policy_denial_or_timeout proof requires non-empty rule and reason');
      }
    }
    const proofVerified = reasons.length === 0;
    return {
      ok: proofVerified,
      terminalState: normState,
      taskCompleted: false,
      proofVerified,
      currentHash,
      executableFileCount: fileCount,
      matchingPassIds: [],
      envRestrictedFailures: [],
      unresolvedFailures: [],
      reasons,
    };
  }

  if (normState !== 'COMPLETED') {
    reasons.push(`Unknown terminalState "${terminalState}" (expected COMPLETED, ESCALATED, or BLOCKED)`);
    return { ok: false, terminalState: normState, taskCompleted: false, proofVerified: false, currentHash, executableFileCount: fileCount, envRestrictedFailures: [], unresolvedFailures: [], reasons };
  }

  if (!fs.existsSync(ledgerAbs)) {
    reasons.push('No verification ledger found');
    return { ok: false, terminalState: 'COMPLETED', taskCompleted: false, currentHash, executableFileCount: fileCount, envRestrictedFailures: [], unresolvedFailures: [], reasons };
  }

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
    terminalState: 'COMPLETED',
    taskCompleted: reasons.length === 0,
    currentHash,
    executableFileCount: fileCount,
    matchingPassIds: validCurrentPasses.map((e) => e.cmd_id),
    envRestrictedFailures,
    unresolvedFailures,
    reasons,
  };
}

export const STATIC_ASSET_EXT_RE = /\.(?:js|mjs|cjs|css|png|jpe?g|gif|webp|avif|svg|woff2?|ttf|otf|ico|map|wasm)(?:\?|#|$)/i;

function normNetFailureKey(item) {
  if (!item || typeof item !== 'object') return String(item || '').trim();
  const method = String(item.method || 'GET').toUpperCase();
  const url = String(item.url || '').trim();
  const status = Number(item.status || 0);
  return `${method} ${url} ${status}`;
}

function isAllowlistedOfflineUrl(url, allowOfflineEndpoints) {
  const target = String(url || '').trim();
  if (!target) return false;
  let targetUrl;
  try {
    targetUrl = new URL(target);
  } catch {
    return false;
  }
  if (targetUrl.protocol !== 'http:' && targetUrl.protocol !== 'https:') return false;

  return allowOfflineEndpoints.some((rule) => {
    const r = String(rule || '').trim();
    if (!r) return false;
    let ruleUrl;
    try {
      ruleUrl = new URL(r);
    } catch {
      return false;
    }
    if (ruleUrl.origin !== targetUrl.origin) return false;
    if (ruleUrl.pathname === '/' && !ruleUrl.search) return false; // reject overly broad origin-wide rules
    if (r === target) return true;
    return ruleUrl.pathname.endsWith('/') && targetUrl.pathname.startsWith(ruleUrl.pathname);
  });
}

function countOccurrences(list) {
  const map = new Map();
  for (const raw of Array.isArray(list) ? list : []) {
    const msg = String(raw).trim();
    if (!msg) continue;
    map.set(msg, (map.get(msg) || 0) + 1);
  }
  return map;
}

/**
 * B4: Deterministic Web UI incremental trace evaluator.
 * Evaluates a structured capture JSON (`{ status, screenshot, consoleErrors, pageErrors, networkFailures, negative4xxTests, domChecks }`)
 * against an optional baseline capture and human-configured offline endpoint allowlist.
 * Note: Browser capture itself is performed externally (e.g., via `extras/browser/playwright-b4-collector.mjs`).
 * In production host integrations, `--no-browser` MUST be controlled by the host runtime, never by agent self-selection.
 */
export function auditUiTrace({
  baseline = null,
  candidate,
  allowOfflineEndpoints = [],
  browserAvailable = true,
} = {}) {
  const violations = [];
  const cand = candidate && typeof candidate === 'object' ? candidate : {};
  const base = baseline && typeof baseline === 'object' ? baseline : {};

  if (browserAvailable) {
    const hasScreenshot = typeof cand.screenshot === 'string' && cand.screenshot.trim().length > 0;
    const hasConsole = Array.isArray(cand.consoleErrors);
    const hasPageErrors = Array.isArray(cand.pageErrors);
    const hasNetwork = Array.isArray(cand.networkFailures);
    if (cand.status !== 'CAPTURED' || !hasScreenshot || !hasConsole || !hasPageErrors || !hasNetwork) {
      violations.push({
        rule: 'b4-missing-evidence-triple',
        reason: 'Browser-capable B4 check requires status=CAPTURED, non-empty screenshot, consoleErrors[], pageErrors[], and networkFailures[]',
      });
    }
  }

  const baseConsoleCounts = countOccurrences(base.consoleErrors);
  const candConsoleCounts = countOccurrences(cand.consoleErrors);
  for (const [msg, count] of candConsoleCounts.entries()) {
    const prevCount = baseConsoleCounts.get(msg) || 0;
    if (count > prevCount) {
      violations.push({
        rule: 'b4-new-console-error',
        reason: `New console.error detected (${prevCount} -> ${count}): ${msg.slice(0, 200)}`,
      });
    }
  }

  const basePageCounts = countOccurrences(base.pageErrors);
  const candPageCounts = countOccurrences(cand.pageErrors);
  for (const [msg, count] of candPageCounts.entries()) {
    const prevCount = basePageCounts.get(msg) || 0;
    if (count > prevCount) {
      violations.push({
        rule: 'b4-new-page-error',
        reason: `New pageerror/uncaught exception detected (${prevCount} -> ${count}): ${msg.slice(0, 200)}`,
      });
    }
  }

  const negTests = Array.isArray(cand.negative4xxTests) ? cand.negative4xxTests : [];
  for (const t of negTests) {
    const passed = t?.errorDomAssertion?.passed === true;
    const observedText = String(t?.errorDomAssertion?.observedText || '').trim();
    if (!passed || !observedText) {
      violations.push({
        rule: 'b4-negative-4xx-missing-dom-assertion',
        reason: `Negative 4xx test "${t?.name || t?.url || 'unnamed'}" must bind a passing DOM assertion with non-empty observedText`,
      });
    }
  }

  const coveredNeg4xx = new Set(
    negTests
      .filter((t) => t?.errorDomAssertion?.passed === true && String(t?.errorDomAssertion?.observedText || '').trim())
      .map((t) => `${String(t.url || '').trim()} ${Number(t.status || 0)}`)
  );

  const baseNet = new Set((Array.isArray(base.networkFailures) ? base.networkFailures : []).map(normNetFailureKey));
  for (const nf of Array.isArray(cand.networkFailures) ? cand.networkFailures : []) {
    if (!nf || typeof nf !== 'object') {
      violations.push({
        rule: 'b4-invalid-network-entry',
        reason: `networkFailures entry must be an object { method, url, status } (got "${String(nf).slice(0, 80)}")`,
      });
      continue;
    }
    const key = normNetFailureKey(nf);
    if (baseNet.has(key)) continue;
    const url = String(nf.url || '');
    const status = Number(nf.status || 0);
    if (isAllowlistedOfflineUrl(url, allowOfflineEndpoints)) continue;

    if (status >= 500) {
      violations.push({
        rule: 'b4-new-5xx',
        reason: `New server 5xx response detected: ${key}`,
      });
    } else if (status === 404 && (nf.isStaticAsset === true || STATIC_ASSET_EXT_RE.test(url))) {
      violations.push({
        rule: 'b4-new-static-404',
        reason: `New static asset 404 detected: ${key}`,
      });
    } else if (status >= 400 && status < 500) {
      let pathname = url;
      try {
        pathname = new URL(url).pathname;
      } catch {
        // keep raw string
      }
      const hasBoundTest = coveredNeg4xx.has(`${url} ${status}`) || coveredNeg4xx.has(`${pathname} ${status}`);
      if (!hasBoundTest) {
        violations.push({
          rule: 'b4-unverified-4xx',
          reason: `New 4xx response without matching passing negative4xxTests DOM assertion: ${key}`,
        });
      }
    }
  }

  const dom = cand.domChecks && typeof cand.domChecks === 'object' ? cand.domChecks : {};
  if (dom.horizontalOverflow === true) {
    violations.push({
      rule: 'b4-horizontal-overflow',
      reason: 'Viewport horizontal overflow detected (scrollWidth > clientWidth)',
    });
  }
  if (Number(dom.brokenImages || 0) > 0) {
    violations.push({
      rule: 'b4-broken-images',
      reason: `Detected ${Number(dom.brokenImages)} broken image(s) (naturalWidth === 0)`,
    });
  }
  if (Number(dom.graphqlErrors || 0) > 0) {
    violations.push({
      rule: 'b4-silent-graphql-error',
      reason: `Detected ${Number(dom.graphqlErrors)} silent GraphQL error(s) inside HTTP 200 payload`,
    });
  }

  return {
    tier: 'B4',
    ok: violations.length === 0,
    browserAvailable,
    violations,
  };
}

function parseCli(argv) {
  const [sub, ...rest] = argv;
  const opts = {
    sub,
    rootDir: process.cwd(),
    baseRef: 'HEAD',
    allowPaths: [],
    cmd: '',
    ledger: '',
    timeoutMs: 30000,
    allowEnvRestricted: false,
    allowInstall: false,
    allowIrreversible: false,
    terminalState: 'COMPLETED',
    escalationProof: null,
    candidatePath: '',
    baselinePath: '',
    allowOfflineEndpoints: [],
    browserAvailable: true,
    json: false,
  };
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a === '--root') opts.rootDir = rest[++i] || '.';
    else if (a === '--base') opts.baseRef = rest[++i] || 'HEAD';
    else if (a === '--allow-paths') opts.allowPaths = (rest[++i] || '').split(',').map((s) => s.trim()).filter(Boolean);
    else if (a === '--cmd') opts.cmd = rest[++i] || '';
    else if (a === '--ledger') opts.ledger = rest[++i] || '';
    else if (a === '--timeout') opts.timeoutMs = Number(rest[++i]) || 30000;
    else if (a === '--allow-env-restricted') opts.allowEnvRestricted = true;
    else if (a === '--allow-install') opts.allowInstall = true;
    else if (a === '--allow-irreversible') opts.allowIrreversible = true;
    else if (a === '--terminal-state') opts.terminalState = rest[++i] || 'COMPLETED';
    else if (a === '--escalation-proof') {
      const raw = rest[++i] || '';
      opts.escalationProof = raw ? JSON.parse(raw) : null;
    } else if (a === '--candidate') opts.candidatePath = rest[++i] || '';
    else if (a === '--baseline') opts.baselinePath = rest[++i] || '';
    else if (a === '--allow-offline-endpoints') {
      opts.allowOfflineEndpoints = (rest[++i] || '').split(',').map((s) => s.trim()).filter(Boolean);
    } else if (a === '--no-browser') opts.browserAvailable = false;
    else if (a === '--json') opts.json = true;
  }
  return opts;
}

const isCli = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename);
if (isCli) {
  const opts = parseCli(process.argv.slice(2));
  if (opts.sub === 'check-cmd') {
    const res = checkCommand({
      cmd: opts.cmd,
      rootDir: opts.rootDir,
      allowInstall: opts.allowInstall,
      allowIrreversible: opts.allowIrreversible,
    });
    if (opts.json) console.log(JSON.stringify(res, null, 2));
    else if (res.ok) console.log(`[harness-mvp] check-cmd (${res.tier}) PASS.`);
    else {
      console.error(`[harness-mvp] check-cmd (${res.tier}) BLOCKED (${res.violations.length} violation(s)):`);
      for (const v of res.violations) console.error(`  - [${v.rule}] ${v.reason}`);
    }
    process.exit(res.ok ? 0 : 1);
  } else if (opts.sub === 'ui-check') {
    if (!opts.candidatePath || !fs.existsSync(opts.candidatePath)) {
      console.error('[harness-mvp] ui-check requires an existing --candidate <trace.json>');
      process.exit(2);
    }
    if (opts.baselinePath && !fs.existsSync(opts.baselinePath)) {
      console.error(`[harness-mvp] ui-check --baseline file not found: ${opts.baselinePath}`);
      process.exit(2);
    }
    let candidate;
    let baseline = null;
    try {
      candidate = JSON.parse(fs.readFileSync(opts.candidatePath, 'utf8'));
      if (opts.baselinePath) baseline = JSON.parse(fs.readFileSync(opts.baselinePath, 'utf8'));
    } catch (err) {
      console.error(`[harness-mvp] ui-check invalid JSON: ${err.message}`);
      process.exit(2);
    }
    const res = auditUiTrace({
      baseline,
      candidate,
      allowOfflineEndpoints: opts.allowOfflineEndpoints,
      browserAvailable: opts.browserAvailable,
    });
    if (opts.json) console.log(JSON.stringify(res, null, 2));
    else if (res.ok) console.log(`[harness-mvp] ui-check (${res.tier}) PASS.`);
    else {
      console.error(`[harness-mvp] ui-check (${res.tier}) BLOCKED (${res.violations.length} violation(s)):`);
      for (const v of res.violations) console.error(`  - [${v.rule}] ${v.reason}`);
    }
    process.exit(res.ok ? 0 : 1);
  } else if (opts.sub === 'audit-diff') {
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
    const res = verifyCheck({
      rootDir: opts.rootDir,
      ledgerPath: opts.ledger,
      allowEnvRestricted: opts.allowEnvRestricted,
      terminalState: opts.terminalState,
      escalationProof: opts.escalationProof,
    });
    if (opts.json) console.log(JSON.stringify(res, null, 2));
    else if (res.ok) console.log(`[harness-mvp] verify-check PASS (state=${res.terminalState}, hash=${res.currentHash.slice(0, 12)})`);
    else {
      console.error(`[harness-mvp] verify-check BLOCKED:`);
      for (const r of res.reasons) console.error(`  - ${r}`);
    }
    process.exit(res.ok ? 0 : 1);
  } else {
    console.error('usage: guard.mjs <check-cmd|ui-check|audit-diff|verify-run|verify-check> ...');
    process.exit(2);
  }
}
