#!/usr/bin/env node
/**
 * privacy-guard/scan.mjs — Zero-dependency cross-platform leak & hardcode guard.
 *
 * Modes:
 *   node packages/privacy-guard/scan.mjs --all    [--root <dir>] [--config <file>] [--json]
 *   node packages/privacy-guard/scan.mjs --staged [--root <dir>] [--config <file>] [--json]
 *
 * Design principles:
 *   - Never hardcode any personal username or private skill name in tracked source code.
 *   - Personal deny-lists are loaded ONLY from gitignored local config (config/privacy-guard.local.json)
 *     or env var AGENT_RIG_DENY_WORDS (comma-separated).
 *   - In --staged mode, reads actual staged blob bytes via `git show :<path>` (never fooled by unstaged edits).
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const DEFAULT_PLACEHOLDER_USERS = new Set([
  'alice',
  'bob',
  'demo',
  'example',
  'your-user',
  'your_user',
  'username',
  'user',
  'runner',
  'vscode',
  'ubuntu',
  'ci',
  'test',
  'developer',
]);

const SKIP_DIRS = new Set(['.git', 'node_modules', 'dist', 'build', '.venv', 'venv', '__pycache__']);

const FORBIDDEN_FILE_RULES = [
  {
    id: 'forbidden-env-file',
    test: (rel) => {
      const base = path.posix.basename(rel).toLowerCase();
      if (base === '.env.example' || base === '.env.sample' || base === '.env.template') return false;
      return base === '.env' || base.startsWith('.env.');
    },
    reason: 'Forbidden environment secret file (.env*)',
  },
  {
    id: 'forbidden-local-config',
    test: (rel) => /\.local\.(json|ya?ml|toml|js|mjs|cjs|env)$/i.test(rel),
    reason: 'Forbidden local machine config (*.local.*)',
  },
  {
    id: 'forbidden-credential-file',
    test: (rel) => {
      const base = path.posix.basename(rel).toLowerCase();
      return (
        base.startsWith('.credentials') ||
        base === 'id_rsa' ||
        base === 'id_ed25519' ||
        base.endsWith('.pem') ||
        base.endsWith('.key')
      );
    },
    reason: 'Forbidden credential or private key file',
  },
  {
    id: 'forbidden-machine-state-dump',
    test: (rel) => {
      const base = path.posix.basename(rel).toLowerCase();
      return base === 'file-index.tsv' || base === 'journal.jsonl';
    },
    reason: 'Forbidden local machine path/operation dump',
  },
];

const BUILTIN_SECRET_RULES = [
  {
    id: 'secret-private-key',
    re: new RegExp('-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----'),
    reason: 'Private key header detected',
  },
  {
    id: 'secret-github-token',
    re: new RegExp('\\bgh[pousr]_[A-Za-z0-9]{20,}\\b'),
    reason: 'GitHub token pattern detected',
  },
  {
    id: 'secret-api-key-sk',
    re: new RegExp('\\bsk-(?:proj-|ant-)?[A-Za-z0-9_-]{20,}\\b'),
    reason: 'API secret key (sk-*) pattern detected',
  },
  {
    id: 'secret-aws-access-key',
    re: new RegExp('\\bAKIA[0-9A-Z]{16}\\b'),
    reason: 'AWS access key ID detected',
  },
  {
    id: 'secret-slack-token',
    re: new RegExp('\\bxox[baprs]-[A-Za-z0-9-]{10,}\\b'),
    reason: 'Slack token pattern detected',
  },
  {
    id: 'secret-bearer-token',
    re: new RegExp('\\bBearer\\s+[A-Za-z0-9._-]{24,}\\b'),
    reason: 'Hardcoded Bearer token detected',
  },
  {
    id: 'secret-google-api-key',
    re: new RegExp('\\bAIza[0-9A-Za-z_-]{35}\\b'),
    reason: 'Google/Gemini API key (AIza*) pattern detected',
  },
];

const WIN_USER_PATH_RE = new RegExp('[A-Za-z]:[\\\\/]Users[\\\\/]([A-Za-z0-9._-]+)', 'g');
const UNIX_USER_PATH_RE = new RegExp('(?:^|[\\s"\'`(])/(?:Users|home)/([A-Za-z0-9._-]+)', 'g');
const WIN_NON_SYSTEM_DRIVE_RE = new RegExp('(?:^|[\\s"\'`(/])([D-Z]):[\\\\/]([^\\s"\'`)>,;]+)', 'g');

function normalizeRel(p) {
  return p.replace(/\\/g, '/').replace(/^\.\//, '');
}

function isBinary(buf) {
  const limit = Math.min(buf.length, 8192);
  for (let i = 0; i < limit; i++) {
    if (buf[i] === 0) return true;
  }
  return false;
}

function loadLocalConfig(rootDir, explicitConfigPath) {
  const cfg = {
    extraDenyWords: [],
    extraDenyPatterns: [],
    allowPlaceholderUsers: new Set(DEFAULT_PLACEHOLDER_USERS),
  };

  const candidates = explicitConfigPath
    ? [path.resolve(rootDir, explicitConfigPath)]
    : [
        path.join(rootDir, 'config', 'privacy-guard.local.json'),
        path.join(rootDir, 'config', 'workbench.local.json'),
      ];

  for (const p of candidates) {
    if (!fs.existsSync(p)) continue;
    const raw = JSON.parse(fs.readFileSync(p, 'utf8'));
    const section = raw.privacyGuard || raw;
    if (Array.isArray(section.extraDenyWords)) {
      for (const w of section.extraDenyWords) {
        if (typeof w === 'string' && w.trim()) cfg.extraDenyWords.push(w.trim());
      }
    }
    if (Array.isArray(section.extraDenyPatterns)) {
      for (const pat of section.extraDenyPatterns) {
        if (typeof pat === 'string' && pat.trim()) cfg.extraDenyPatterns.push(new RegExp(pat, 'i'));
      }
    }
    if (Array.isArray(section.allowPlaceholderUsers)) {
      for (const u of section.allowPlaceholderUsers) {
        if (typeof u === 'string' && u.trim()) cfg.allowPlaceholderUsers.add(u.trim().toLowerCase());
      }
    }
  }

  const envWords = (process.env.AGENT_RIG_DENY_WORDS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  cfg.extraDenyWords.push(...envWords);

  return cfg;
}

function walkTrackedOrAll(rootDir) {
  try {
    const out = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], {
      cwd: rootDir,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const list = out
      .split('\0')
      .map((s) => normalizeRel(s.trim()))
      .filter(Boolean);
    return list.filter((rel) => fs.existsSync(path.join(rootDir, rel)));
  } catch {
    const out = [];
    function walk(dir, rel = '') {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        if (SKIP_DIRS.has(e.name)) continue;
        const abs = path.join(dir, e.name);
        const r = rel ? `${rel}/${e.name}` : e.name;
        if (e.isDirectory()) walk(abs, r);
        else if (e.isFile()) out.push(r);
      }
    }
    walk(rootDir);
    return out;
  }
}

function listStagedFiles(rootDir) {
  const out = execFileSync('git', ['diff', '--cached', '--name-only', '--diff-filter=ACMR', '-z'], {
    cwd: rootDir,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return out
    .split('\0')
    .map((s) => normalizeRel(s.trim()))
    .filter(Boolean);
}

function readStagedBlob(rootDir, rel) {
  return execFileSync('git', ['show', `:${rel}`], {
    cwd: rootDir,
    maxBuffer: 16 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function isPlaceholderDrivePath(rest) {
  return rest.startsWith('<') || /^example(?:[\\/]|$)/i.test(rest) || /^demo(?:[\\/]|$)/i.test(rest);
}

export function scanBuffer(rel, buf, cfg) {
  const findings = [];
  const norm = normalizeRel(rel);

  // 1. Forbidden file name check (never bypassable by inline comment)
  for (const rule of FORBIDDEN_FILE_RULES) {
    if (rule.test(norm)) {
      findings.push({ file: norm, line: 0, rule: rule.id, reason: rule.reason, snippet: norm });
    }
  }

  if (isBinary(buf)) return findings;
  const text = buf.toString('utf8');
  const lines = text.split(/\r?\n/);

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const lineNo = i + 1;
    const hasInlineIgnore = /privacy-guard-ignore/.test(line);

    // 2. Private deny words & patterns (never bypassable by inline ignore)
    for (const word of cfg.extraDenyWords) {
      if (line.toLowerCase().includes(word.toLowerCase())) {
        findings.push({
          file: norm,
          line: lineNo,
          rule: 'custom-deny-word',
          reason: 'Matched private deny word from local config/env',
          snippet: '[REDACTED_CUSTOM_MATCH]',
        });
      }
    }
    for (const re of cfg.extraDenyPatterns) {
      if (re.test(line)) {
        findings.push({
          file: norm,
          line: lineNo,
          rule: 'custom-deny-pattern',
          reason: 'Matched private deny regex from local config',
          snippet: '[REDACTED_CUSTOM_MATCH]',
        });
      }
    }

    if (hasInlineIgnore) continue;

    // 3. Built-in secrets & tokens
    for (const rule of BUILTIN_SECRET_RULES) {
      if (rule.re.test(line)) {
        findings.push({
          file: norm,
          line: lineNo,
          rule: rule.id,
          reason: rule.reason,
          snippet: '[REDACTED_SECRET_MATCH]',
        });
      }
    }

    // 4. Hardcoded user home paths (Windows / macOS / Linux)
    WIN_USER_PATH_RE.lastIndex = 0;
    let m;
    while ((m = WIN_USER_PATH_RE.exec(line)) !== null) {
      const user = (m[1] || '').toLowerCase();
      if (!cfg.allowPlaceholderUsers.has(user)) {
        findings.push({
          file: norm,
          line: lineNo,
          rule: 'hardcoded-user-home',
          reason: `Hardcoded Windows user directory detected (${m[0].slice(0, 12)}...)`,
          snippet: line.trim().slice(0, 120),
        });
      }
    }

    UNIX_USER_PATH_RE.lastIndex = 0;
    while ((m = UNIX_USER_PATH_RE.exec(line)) !== null) {
      const user = (m[1] || '').toLowerCase();
      if (!cfg.allowPlaceholderUsers.has(user)) {
        findings.push({
          file: norm,
          line: lineNo,
          rule: 'hardcoded-user-home',
          reason: `Hardcoded Unix home directory detected (user=${user})`,
          snippet: line.trim().slice(0, 120),
        });
      }
    }

    // 5. Hardcoded Windows non-system drive paths (drives D through Z)
    WIN_NON_SYSTEM_DRIVE_RE.lastIndex = 0;
    while ((m = WIN_NON_SYSTEM_DRIVE_RE.exec(line)) !== null) {
      const rest = m[2] || '';
      if (!isPlaceholderDrivePath(rest)) {
        findings.push({
          file: norm,
          line: lineNo,
          rule: 'hardcoded-windows-drive',
          reason: `Hardcoded Windows drive path detected (${m[1]}:\\...)`,
          snippet: line.trim().slice(0, 120),
        });
      }
    }
  }

  return findings;
}

export function runScan({ mode = 'all', rootDir = process.cwd(), configPath = '' } = {}) {
  const cfg = loadLocalConfig(rootDir, configPath);
  const files = mode === 'staged' ? listStagedFiles(rootDir) : walkTrackedOrAll(rootDir);
  const findings = [];

  for (const rel of files) {
    let buf;
    if (mode === 'staged') {
      buf = readStagedBlob(rootDir, rel);
    } else {
      const abs = path.join(rootDir, rel);
      try {
        buf = fs.readFileSync(abs);
      } catch {
        continue;
      }
    }
    findings.push(...scanBuffer(rel, buf, cfg));
  }

  return {
    mode,
    rootDir,
    scannedFiles: files.length,
    findingsCount: findings.length,
    ok: findings.length === 0,
    findings,
  };
}

function parseArgs(argv) {
  const opts = { mode: 'all', rootDir: process.cwd(), configPath: '', json: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--staged') opts.mode = 'staged';
    else if (a === '--all') opts.mode = 'all';
    else if (a === '--json') opts.json = true;
    else if (a === '--root') opts.rootDir = path.resolve(argv[++i] || '.');
    else if (a === '--config') opts.configPath = argv[++i] || '';
  }
  return opts;
}

const isCli = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename);
if (isCli) {
  const opts = parseArgs(process.argv.slice(2));
  const res = runScan(opts);
  if (opts.json) {
    console.log(JSON.stringify(res, null, 2));
  } else if (res.ok) {
    console.log(`[privacy-guard] PASS (${res.mode}): scanned ${res.scannedFiles} file(s), 0 finding(s).`);
  } else {
    console.error(`[privacy-guard] BLOCKED (${res.mode}): ${res.findingsCount} finding(s) across ${res.scannedFiles} file(s):`);
    for (const f of res.findings) {
      console.error(`  - ${f.file}:${f.line} [${f.rule}] ${f.reason}`);
    }
  }
  process.exit(res.ok ? 0 : 1);
}
