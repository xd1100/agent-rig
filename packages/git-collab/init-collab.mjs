#!/usr/bin/env node
/**
 * init-collab.mjs — Cross-platform multi-agent Git Worktree collaborator & dual-layer guard installer.
 *
 * Zero MSYS2 / sh.exe dependency: installs direct-Node CJS/ESM dual-compatible `pre-commit` (client)
 * and `pre-receive` (bare server) hooks that work inside Windows sandboxes as well as macOS/Linux.
 *
 * Usage:
 *   node packages/git-collab/init-collab.mjs --target <workspaceDir> --bare <bareRepoDir> [--agents a1,a2] [--name proj]
 *   node packages/git-collab/init-collab.mjs --harden <workspaceDir> [--bare <bareRepoDir>]
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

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

const DEFAULT_GITATTRIBUTES = `* text=auto eol=lf\n*.ps1 text eol=crlf\n*.bat text eol=crlf\n*.cmd text eol=crlf\n`;
const DEFAULT_GITIGNORE = [
  '*.log',
  '*.tmp',
  '*.bak',
  '*.swp',
  '.DS_Store',
  'Thumbs.db',
  'node_modules/',
  '__pycache__/',
  '*.pyc',
  'build/',
  'dist/',
  '*.local.json',
  '.env',
  '',
].join('\n');

function git(args, cwd = undefined) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

export function resolveShebang(mode = 'auto', execPath = process.execPath) {
  const nodeBin = String(execPath || 'node').replace(/\\/g, '/');
  if (mode === 'env') return '#!/usr/bin/env node';
  if (mode === 'direct') return `#!${nodeBin}`;
  return /\s/.test(nodeBin) ? '#!/usr/bin/env node' : `#!${nodeBin}`;
}

export function buildPreCommitHook(allowedPrefixes, shebang = 'auto') {
  const shebangLine = resolveShebang(shebang);
  const prefixesJson = JSON.stringify([...new Set(allowedPrefixes)]);
  return [
    shebangLine,
    `Promise.all([import('node:fs'), import('node:path'), import('node:child_process')])`,
    `  .then(([fsMod, pathMod, cp]) => {`,
    `    const fs = fsMod.default;`,
    `    const path = pathMod.default;`,
    `    const runGit = (args) => cp.spawnSync('git', args, { encoding: 'utf8' });`,
    `    if (runGit(['rev-parse', '--verify', 'HEAD']).status !== 0) process.exit(0);`,
    `    const gitDir = runGit(['rev-parse', '--git-dir']).stdout.trim();`,
    `    if (fs.existsSync(path.join(gitDir, 'rebase-merge')) || fs.existsSync(path.join(gitDir, 'rebase-apply'))) process.exit(0);`,
    `    const branch = (runGit(['rev-parse', '--abbrev-ref', 'HEAD']).stdout || 'HEAD').trim();`,
    `    if (branch === 'main' || branch === 'master') {`,
    `      if (fs.existsSync(path.join(gitDir, 'MERGE_HEAD'))) process.exit(0);`,
    `      console.error("[GIT-COLLAB GUARD] Direct commit on '" + branch + "' is forbidden! Use wt-<agent> and merge --no-ff.");`,
    `      process.exit(1);`,
    `    }`,
    `    if (branch === 'HEAD') {`,
    `      console.error('[GIT-COLLAB GUARD] Commit on detached HEAD outside rebase is forbidden.');`,
    `      process.exit(1);`,
    `    }`,
    `    const allowed = new Set(${prefixesJson});`,
    `    const slash = branch.indexOf('/');`,
    `    const prefix = slash > 0 ? branch.slice(0, slash) : '';`,
    `    const topic = slash > 0 ? branch.slice(slash + 1) : '';`,
    `    if (!prefix || !topic || !allowed.has(prefix)) {`,
    `      console.error("[GIT-COLLAB GUARD] Branch '" + branch + "' must carry an allowed prefix: <agent>/<topic>");`,
    `      process.exit(1);`,
    `    }`,
    `    process.exit(0);`,
    `  })`,
    `  .catch((err) => {`,
    `    console.error(err);`,
    `    process.exit(1);`,
    `  });`,
    '',
  ].join('\n');
}

export function buildPreReceiveHook(shebang = 'auto') {
  const shebangLine = resolveShebang(shebang);
  return [
    shebangLine,
    `Promise.all([import('node:fs'), import('node:child_process')])`,
    `  .then(([fsMod, cp]) => {`,
    `    const fs = fsMod.default;`,
    `    const ZERO = '0'.repeat(40);`,
    `    const input = fs.readFileSync(0, 'utf8').trim();`,
    `    if (!input) process.exit(0);`,
    `    const runGit = (args) => cp.spawnSync('git', args, { encoding: 'utf8' });`,
    `    for (const rawLine of input.split(/\\r?\\n/)) {`,
    `      const line = rawLine.trim();`,
    `      if (!line) continue;`,
    `      const [oldrev, newrev, refname] = line.split(/\\s+/);`,
    `      if (newrev === ZERO) {`,
    `        console.error("[GIT-COLLAB pre-receive] Deleting shared branch/ref '" + refname + "' is forbidden.");`,
    `        process.exit(1);`,
    `      }`,
    `      if (oldrev !== ZERO) {`,
    `        const anc = runGit(['merge-base', '--is-ancestor', oldrev, newrev]);`,
    `        if (anc.status !== 0) {`,
    `          console.error("[GIT-COLLAB pre-receive] Non-fast-forward force push on '" + refname + "' is forbidden.");`,
    `          process.exit(1);`,
    `        }`,
    `      }`,
    `      if ((refname === 'refs/heads/main' || refname === 'refs/heads/master') && oldrev !== ZERO) {`,
    `        const revList = runGit(['rev-list', '--first-parent', oldrev + '..' + newrev]);`,
    `        const commits = (revList.stdout || '').trim().split(/\\r?\\n/).filter(Boolean);`,
    `        for (const c of commits) {`,
    `          const parents = (runGit(['rev-list', '--parents', '-n', '1', c]).stdout || '').trim().split(/\\s+/);`,
    `          if (parents.length < 3) {`,
    `            console.error('[GIT-COLLAB pre-receive] Direct single-parent commit (' + c + ') on main is forbidden! Use git merge --no-ff.');`,
    `            process.exit(1);`,
    `          }`,
    `        }`,
    `      }`,
    `    }`,
    `    process.exit(0);`,
    `  })`,
    `  .catch((err) => {`,
    `    console.error(err);`,
    `    process.exit(1);`,
    `  });`,
    '',
  ].join('\n');
}

function writeHook(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, 'utf8');
  try {
    fs.chmodSync(filePath, 0o755);
  } catch {
    // Windows chmod is a no-op
  }
}

export function installRepoGuards({ workspaceDir, bareDir, agents = [] }) {
  const rootAbs = path.resolve(workspaceDir);
  const mainDir = path.join(rootAbs, 'main');
  if (!fs.existsSync(mainDir)) throw new Error(`Main checkout not found: ${mainDir}`);

  let bareAbs = bareDir ? path.resolve(bareDir) : '';
  if (!bareAbs) {
    const localBare = path.join(rootAbs, 'shared.git');
    if (fs.existsSync(localBare)) {
      bareAbs = localBare;
    } else {
      const originUrl = git(['-C', mainDir, 'remote', 'get-url', 'origin']);
      if (originUrl && fs.existsSync(originUrl)) bareAbs = path.resolve(originUrl);
    }
  }
  if (!bareAbs || !fs.existsSync(bareAbs)) throw new Error(`Bare repo not found: ${bareAbs}`);

  git(['-C', bareAbs, 'config', 'receive.denyNonFastForwards', 'true']);
  git(['-C', bareAbs, 'config', 'receive.denyDeletes', 'true']);
  git(['-C', bareAbs, 'config', 'core.quotepath', 'false']);

  git(['-C', mainDir, 'config', 'core.autocrlf', 'false']);
  git(['-C', mainDir, 'config', 'core.quotepath', 'false']);

  writeHook(path.join(bareAbs, 'hooks', 'pre-receive'), buildPreReceiveHook());

  let commonDir = git(['-C', mainDir, 'rev-parse', '--git-common-dir']);
  if (!path.isAbsolute(commonDir)) commonDir = path.resolve(mainDir, commonDir);
  const allowedPrefixes = [...DEFAULT_ALLOWED_PREFIXES, ...agents];
  writeHook(path.join(commonDir, 'hooks', 'pre-commit'), buildPreCommitHook(allowedPrefixes));

  const regDir = path.join(rootAbs, 'worktrees.d');
  fs.mkdirSync(regDir, { recursive: true });

  const wtRaw = git(['-C', mainDir, 'worktree', 'list', '--porcelain']);
  const blocks = wtRaw.split(/\r?\n\r?\n/);
  for (const block of blocks) {
    const wtLine = block.split(/\r?\n/).find((l) => l.startsWith('worktree '));
    const brLine = block.split(/\r?\n/).find((l) => l.startsWith('branch refs/heads/'));
    if (!wtLine) continue;
    const wtPath = wtLine.slice(9).trim();
    const leaf = path.basename(wtPath);
    if (!leaf.startsWith('wt-')) continue;
    const ag = leaf.slice(3);
    const regFile = path.join(regDir, `${ag}.json`);
    if (!fs.existsSync(regFile)) {
      const desc = {
        agent: ag,
        worktree: leaf,
        branch: brLine ? brLine.slice('branch refs/heads/'.length).trim() : '',
        write_scopes: [],
        status: 'idle',
        updated_at: new Date().toISOString(),
      };
      fs.writeFileSync(regFile, `${JSON.stringify(desc, null, 2)}\n`, 'utf8');
    }
  }

  return { workspaceDir: rootAbs, bareDir: bareAbs };
}

export function initCollabRepo({
  workspaceDir,
  bareDir,
  agents = ['claude', 'codex', 'agy'],
  name = '',
  skipInitialPush = false,
}) {
  const wsAbs = path.resolve(workspaceDir);
  const bareAbs = bareDir ? path.resolve(bareDir) : path.join(wsAbs, 'shared.git');
  const projectName = name || path.basename(wsAbs);

  if (fs.existsSync(path.join(wsAbs, 'main'))) {
    throw new Error(`Workspace already initialized: ${wsAbs}`);
  }
  if (fs.existsSync(bareAbs)) {
    throw new Error(`Bare repo already exists: ${bareAbs}`);
  }

  fs.mkdirSync(wsAbs, { recursive: true });
  fs.mkdirSync(path.dirname(bareAbs), { recursive: true });

  const mainDir = path.join(wsAbs, 'main');
  git(['init', '--bare', '--initial-branch=main', bareAbs]);
  git(['init', '--initial-branch=main', mainDir]);
  git(['-C', mainDir, 'remote', 'add', 'origin', bareAbs]);
  git(['-C', mainDir, 'config', 'core.autocrlf', 'false']);
  git(['-C', mainDir, 'config', 'core.quotepath', 'false']);
  git(['-C', mainDir, 'config', 'user.name', 'agent-rig-init']);
  git(['-C', mainDir, 'config', 'user.email', 'init@agent-rig.local']);

  fs.writeFileSync(path.join(mainDir, '.gitattributes'), DEFAULT_GITATTRIBUTES, 'utf8');
  fs.writeFileSync(path.join(mainDir, '.gitignore'), DEFAULT_GITIGNORE, 'utf8');
  fs.writeFileSync(path.join(mainDir, 'README.md'), `# ${projectName}\n\nMulti-agent Git Worktree collaboration repository.\n`, 'utf8');

  git(['-C', mainDir, 'add', '.gitattributes', '.gitignore', 'README.md']);
  git(['-C', mainDir, 'commit', '-m', 'chore: init multi-agent collab repository skeleton']);
  if (!skipInitialPush) {
    git(['-C', mainDir, 'push', '-u', 'origin', 'main']);
  }

  for (const ag of agents) {
    const clean = ag.trim();
    if (!clean) continue;
    const wtPath = path.join(wsAbs, `wt-${clean}`);
    git(['-C', mainDir, 'worktree', 'add', '-b', `${clean}/init`, wtPath, 'main']);
  }

  installRepoGuards({ workspaceDir: wsAbs, bareDir: bareAbs, agents });
  return { workspaceDir: wsAbs, bareDir: bareAbs, mainDir, agents };
}

function parseCli(argv) {
  const opts = { target: '', bare: '', harden: '', name: '', skipInitialPush: false, agents: ['claude', 'codex', 'agy'] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--target') opts.target = argv[++i] || '';
    else if (a === '--bare') opts.bare = argv[++i] || '';
    else if (a === '--harden') opts.harden = argv[++i] || '';
    else if (a === '--name') opts.name = argv[++i] || '';
    else if (a === '--skip-initial-push') opts.skipInitialPush = true;
    else if (a === '--agents') {
      opts.agents = (argv[++i] || '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    }
  }
  return opts;
}

const isCli = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename);
if (isCli) {
  const opts = parseCli(process.argv.slice(2));
  if (opts.harden) {
    const res = installRepoGuards({ workspaceDir: opts.harden, bareDir: opts.bare, agents: opts.agents });
    console.log(`[git-collab] Hardened guards on ${res.workspaceDir} (bare: ${res.bareDir})`);
  } else if (opts.target) {
    const res = initCollabRepo({
      workspaceDir: opts.target,
      bareDir: opts.bare,
      agents: opts.agents,
      name: opts.name,
      skipInitialPush: opts.skipInitialPush,
    });
    console.log(`[git-collab] Initialized ${res.workspaceDir} (bare: ${res.bareDir}, agents: ${res.agents.join(',')})`);
  } else {
    console.error('usage: init-collab.mjs --target <workspaceDir> [--bare <bareDir>] [--agents a,b] [--name proj] [--skip-initial-push] | --harden <workspaceDir>');
    process.exit(2);
  }
}
