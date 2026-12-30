#!/usr/bin/env node
/**
 * install-hooks.mjs — Cross-platform Git hook installer (zero MSYS2 sh.exe dependency when path has no spaces).
 *
 * Writes a direct-Node pre-commit hook into the repo's common git hooks dir (`rev-parse --git-common-dir`),
 * working cleanly in regular repos, Git worktrees, AND external repositories without copying `agent-rig`.
 *
 * Flags:
 *   --root <dir>                Target repository or worktree path (default: cwd)
 *   --with-collab               Chain multi-agent branch/main guards before privacy-guard --staged
 *   --shebang auto|direct|env   Shebang strategy (default: auto — direct when no spaces, env when spaces exist)
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const DEFAULT_SCANNER = path.resolve(import.meta.dirname, 'scan.mjs').replace(/\\/g, '/');

const DEFAULT_ALLOWED_PREFIXES = [
  'dsh',
  'qoder',
  'qodercn',
  'agy',
  'antigravity',
  'codex',
  'kimi',
  'claude',
  'workbuddy',
  'wb',
  'lead',
  'feat',
  'fix',
];

export function resolveShebang(mode = 'auto', execPath = process.execPath) {
  const nodeBin = String(execPath || 'node').replace(/\\/g, '/');
  if (mode === 'env') return '#!/usr/bin/env node';
  if (mode === 'direct') return `#!${nodeBin}`;
  return /\s/.test(nodeBin) ? '#!/usr/bin/env node' : `#!${nodeBin}`;
}

function resolveHooksDir(rootAbs) {
  try {
    let commonDir = execFileSync('git', ['-C', rootAbs, 'rev-parse', '--git-common-dir'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
    if (!path.isAbsolute(commonDir)) {
      commonDir = path.resolve(rootAbs, commonDir);
    }
    const hooksDir = path.join(commonDir, 'hooks');
    fs.mkdirSync(hooksDir, { recursive: true });
    return hooksDir;
  } catch {
    throw new Error(`Not a git repository: ${rootAbs}`);
  }
}

export function installPreCommitHook(repoRoot = process.cwd(), options = {}) {
  const {
    withCollab = false,
    allowedPrefixes = DEFAULT_ALLOWED_PREFIXES,
    shebang = 'auto',
    fallbackScanner = DEFAULT_SCANNER,
  } = options;
  const rootAbs = path.resolve(repoRoot);
  const hooksDir = resolveHooksDir(rootAbs);
  const shebangLine = resolveShebang(shebang);
  const fallbackLiteral = JSON.stringify(String(fallbackScanner).replace(/\\/g, '/'));

  let hookBody;
  if (withCollab) {
    const prefixesJson = JSON.stringify([...new Set(allowedPrefixes)]);
    hookBody = [
      shebangLine,
      `Promise.all([import('node:fs'), import('node:path'), import('node:child_process')])`,
      `  .then(([fsMod, pathMod, cp]) => {`,
      `    const fs = fsMod.default;`,
      `    const path = pathMod.default;`,
      `    const runGit = (args) => cp.spawnSync('git', args, { encoding: 'utf8' });`,
      `    const hasHead = runGit(['rev-parse', '--verify', 'HEAD']).status === 0;`,
      `    if (hasHead) {`,
      `      const gitDir = runGit(['rev-parse', '--git-dir']).stdout.trim();`,
      `      const inRebase = fs.existsSync(path.join(gitDir, 'rebase-merge')) || fs.existsSync(path.join(gitDir, 'rebase-apply'));`,
      `      if (!inRebase) {`,
      `        const branch = (runGit(['rev-parse', '--abbrev-ref', 'HEAD']).stdout || 'HEAD').trim();`,
      `        if (branch === 'main' || branch === 'master') {`,
      `          if (!fs.existsSync(path.join(gitDir, 'MERGE_HEAD'))) {`,
      `            console.error("[GIT-COLLAB GUARD] Direct commit on '" + branch + "' is forbidden! Use wt-<agent> and merge --no-ff.");`,
      `            process.exit(1);`,
      `          }`,
      `        } else if (branch === 'HEAD') {`,
      `          console.error('[GIT-COLLAB GUARD] Commit on detached HEAD outside rebase is forbidden.');`,
      `          process.exit(1);`,
      `        } else {`,
      `          const allowed = new Set(${prefixesJson});`,
      `          const slash = branch.indexOf('/');`,
      `          const prefix = slash > 0 ? branch.slice(0, slash) : '';`,
      `          const topic = slash > 0 ? branch.slice(slash + 1) : '';`,
      `          if (!prefix || !topic || !allowed.has(prefix)) {`,
      `            console.error("[GIT-COLLAB GUARD] Branch '" + branch + "' must carry an allowed prefix: <agent>/<topic>");`,
      `            process.exit(1);`,
      `          }`,
      `        }`,
      `      }`,
      `    }`,
      `    const top = runGit(['rev-parse', '--show-toplevel']);`,
      `    if (top.status !== 0) {`,
      `      console.error('[privacy-guard] ERROR: failed to resolve git repository root.');`,
      `      process.exit(1);`,
      `    }`,
      `    const root = top.stdout.trim();`,
      `    const localScanner = path.join(root, 'packages', 'privacy-guard', 'scan.mjs');`,
      `    const scanner = fs.existsSync(localScanner) ? localScanner : ${fallbackLiteral};`,
      `    if (!fs.existsSync(scanner)) {`,
      `      console.error('[privacy-guard] ERROR: scanner not found at ' + scanner);`,
      `      process.exit(1);`,
      `    }`,
      `    const res = cp.spawnSync(process.execPath, [scanner, '--staged', '--root', root], { stdio: 'inherit' });`,
      `    process.exit(res.status === null ? 1 : res.status);`,
      `  })`,
      `  .catch((err) => {`,
      `    console.error(err);`,
      `    process.exit(1);`,
      `  });`,
      '',
    ].join('\n');
  } else {
    hookBody = [
      shebangLine,
      `Promise.all([import('node:fs'), import('node:path'), import('node:child_process')])`,
      `  .then(([fsMod, pathMod, cp]) => {`,
      `    const fs = fsMod.default;`,
      `    const path = pathMod.default;`,
      `    const root = cp.execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();`,
      `    const localScanner = path.join(root, 'packages', 'privacy-guard', 'scan.mjs');`,
      `    const scanner = fs.existsSync(localScanner) ? localScanner : ${fallbackLiteral};`,
      `    if (!fs.existsSync(scanner)) {`,
      `      console.error('[privacy-guard] ERROR: scanner not found at ' + scanner);`,
      `      process.exit(1);`,
      `    }`,
      `    const res = cp.spawnSync(process.execPath, [scanner, '--staged', '--root', root], { stdio: 'inherit' });`,
      `    process.exit(res.status === null ? 1 : res.status);`,
      `  })`,
      `  .catch((err) => {`,
      `    console.error(err);`,
      `    process.exit(1);`,
      `  });`,
      '',
    ].join('\n');
  }

  const hookPath = path.join(hooksDir, 'pre-commit');
  fs.writeFileSync(hookPath, Buffer.from(hookBody, 'utf8'));
  try {
    fs.chmodSync(hookPath, 0o755);
  } catch {
    // Windows chmod is a no-op
  }
  return hookPath;
}

const isCli = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename);
if (isCli) {
  let targetRoot = process.cwd();
  let withCollab = false;
  let shebang = 'auto';
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--root' && argv[i + 1]) targetRoot = argv[++i];
    else if (argv[i] === '--with-collab') withCollab = true;
    else if (argv[i] === '--shebang' && argv[i + 1]) shebang = argv[++i];
  }
  const installed = installPreCommitHook(targetRoot, { withCollab, shebang });
  const label = withCollab ? 'combined git-collab + privacy-guard' : 'privacy-guard';
  console.log(`[agent-rig] Installed ${label} pre-commit hook (shebang=${shebang}) -> ${installed}`);
}
