#!/usr/bin/env node
/**
 * file-index.mjs — Zero-daemon, zero-UAC offline file & directory indexer (config-driven, zero personal hardcodes).
 *
 * Usage:
 *   node extras/windows/file-index.mjs build  [--roots dir1,dir2] [--state-dir dir] [--config file] [--json]
 *   node extras/windows/file-index.mjs search <terms...> [--ext .pdf,.md] [--type dir|file] [--drive D] [--regex] [--limit 30] [--state-dir dir] [--json]
 *   node extras/windows/file-index.mjs stats  [--state-dir dir] [--json]
 */
import fs from 'node:fs';
import path from 'node:path';

const DEFAULT_SHALLOW_DIR_NAMES = [
  'node_modules',
  '.git',
  'shared.git',
  '_quarantine',
  '$recycle.bin',
  'system volume information',
  '__pycache__',
  '.venv',
  'venv',
  '.gradle',
  '.pnpm-store',
  'pnpm-cache',
  'npm-cache',
  'cache',
  'code cache',
  'gpucache',
  'shader_cache',
  'shadercache',
  'crashpad',
  'logs',
  'temp',
  'tmp',
];

const MAX_DEPTH = 9;

function formatSize(b) {
  if (b >= 1073741824) return `${(b / 1073741824).toFixed(2)} GB`;
  if (b >= 1048576) return `${(b / 1048576).toFixed(1)} MB`;
  if (b >= 1024) return `${(b / 1024).toFixed(1)} KB`;
  return `${b} B`;
}

function loadConfig(opts) {
  let raw = {};
  const cfgFile = opts.configPath || process.env.FILE_INDEX_CONFIG || '';
  if (cfgFile && fs.existsSync(cfgFile)) {
    raw = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
  }
  const section = raw.fileIndex || raw;
  const stateDir = path.resolve(
    opts.stateDir || process.env.FILE_INDEX_STATE_DIR || section.stateDir || path.join(process.cwd(), 'data', 'state')
  );
  const roots =
    opts.roots && opts.roots.length
      ? opts.roots.map((r) => path.resolve(r))
      : Array.isArray(section.roots) && section.roots.length
      ? section.roots.map((r) => path.resolve(r))
      : [process.cwd()];
  const shallow = new Set([
    ...DEFAULT_SHALLOW_DIR_NAMES,
    ...((section.extraShallowDirs || []).map((s) => String(s).toLowerCase())),
  ]);
  return {
    stateDir,
    indexFile: path.join(stateDir, 'file-index.tsv'),
    metaFile: path.join(stateDir, 'file-index.meta.json'),
    roots,
    shallow,
  };
}

function buildIndex(cfg) {
  const t0 = Date.now();
  fs.mkdirSync(cfg.stateDir, { recursive: true });

  const lines = [];
  let dirCount = 0;
  let fileCount = 0;

  function scanDir(dir, depth) {
    if (depth > MAX_DEPTH) return;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      const low = e.name.toLowerCase();
      let st;
      try {
        st = fs.lstatSync(full);
      } catch {
        continue;
      }
      if (st.isSymbolicLink()) continue;

      const mdate = new Date(st.mtimeMs).toISOString().slice(0, 10);
      if (st.isDirectory()) {
        if (low === '$recycle.bin' || low === 'system volume information' || low === '_quarantine') continue;
        dirCount++;
        lines.push(`D\t0\t${mdate}\t${full}`);
        if (cfg.shallow.has(low)) continue;
        scanDir(full, depth + 1);
      } else if (st.isFile()) {
        fileCount++;
        lines.push(`F\t${st.size}\t${mdate}\t${full}`);
      }
    }
  }

  for (const r of cfg.roots) {
    if (fs.existsSync(r)) scanDir(r, 0);
  }

  fs.writeFileSync(cfg.indexFile, `${lines.join('\n')}\n`, 'utf8');
  const elapsedMs = Date.now() - t0;
  const indexBytes = fs.statSync(cfg.indexFile).size;
  const meta = {
    builtAt: new Date().toISOString(),
    roots: cfg.roots,
    totalEntries: lines.length,
    dirs: dirCount,
    files: fileCount,
    indexBytes,
    elapsedMs,
  };
  fs.writeFileSync(cfg.metaFile, `${JSON.stringify(meta, null, 2)}\n`, 'utf8');
  return meta;
}

function loadMeta(cfg) {
  try {
    return JSON.parse(fs.readFileSync(cfg.metaFile, 'utf8'));
  } catch {
    return null;
  }
}

function parseFlags(argv) {
  const opts = {
    stateDir: '',
    configPath: '',
    roots: [],
    exts: null,
    type: '',
    drive: '',
    regex: false,
    limit: 30,
    json: false,
    terms: [],
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--state-dir') opts.stateDir = argv[++i] || '';
    else if (a === '--config') opts.configPath = argv[++i] || '';
    else if (a === '--roots') opts.roots = (argv[++i] || '').split(',').map((s) => s.trim()).filter(Boolean);
    else if (a === '--ext') {
      opts.exts = new Set((argv[++i] || '').toLowerCase().split(',').filter(Boolean).map((x) => (x.startsWith('.') ? x : `.${x}`)));
    } else if (a === '--type') {
      const v = (argv[++i] || '').toLowerCase();
      opts.type = v.startsWith('d') ? 'D' : v.startsWith('f') ? 'F' : '';
    } else if (a === '--drive') opts.drive = (argv[++i] || '').replace(':', '').toUpperCase();
    else if (a === '--regex') opts.regex = true;
    else if (a === '--limit') opts.limit = parseInt(argv[++i], 10) || 30;
    else if (a === '--json') opts.json = true;
    else opts.terms.push(a);
  }
  return opts;
}

function cmdBuild(argv) {
  const opts = parseFlags(argv);
  const cfg = loadConfig(opts);
  const meta = buildIndex(cfg);
  if (opts.json) {
    console.log(JSON.stringify(meta, null, 2));
    return;
  }
  console.log(`Index built (${meta.totalEntries} entries: ${meta.dirs} dirs / ${meta.files} files) -> ${cfg.indexFile}`);
}

function cmdStats(argv) {
  const opts = parseFlags(argv);
  const cfg = loadConfig(opts);
  const meta = loadMeta(cfg);
  if (!meta || !fs.existsSync(cfg.indexFile)) {
    console.error('Index not found; run `node extras/windows/file-index.mjs build` first.');
    process.exit(1);
  }
  if (opts.json) {
    console.log(JSON.stringify(meta, null, 2));
    return;
  }
  console.log(`BuiltAt: ${meta.builtAt} | Entries: ${meta.totalEntries} | Size: ${formatSize(meta.indexBytes)}`);
}

function cmdSearch(argv) {
  const opts = parseFlags(argv);
  const cfg = loadConfig(opts);
  if (!opts.terms.length) {
    console.error('usage: file-index search <terms...> [--ext .pdf,.md] [--type dir|file] [--drive D] [--regex] [--limit 30] [--json]');
    process.exit(2);
  }
  let meta = loadMeta(cfg);
  if (!meta || !fs.existsSync(cfg.indexFile)) meta = buildIndex(cfg);

  const t0 = Date.now();
  const lines = fs.readFileSync(cfg.indexFile, 'utf8').split('\n');
  const re = opts.regex ? new RegExp(opts.terms.join('.*'), 'i') : null;
  const lowTerms = opts.terms.map((t) => t.toLowerCase());

  const hits = [];
  for (const line of lines) {
    if (!line) continue;
    const t1 = line.indexOf('\t');
    const t2 = line.indexOf('\t', t1 + 1);
    const t3 = line.indexOf('\t', t2 + 1);
    if (t3 < 0) continue;

    const kind = line.slice(0, t1);
    if (opts.type && kind !== opts.type) continue;
    const full = line.slice(t3 + 1);
    if (opts.drive && full[0].toUpperCase() !== opts.drive) continue;
    if (opts.exts) {
      if (kind !== 'F') continue;
      if (!opts.exts.has(path.extname(full).toLowerCase())) continue;
    }

    let ok = true;
    if (re) ok = re.test(full);
    else {
      const low = full.toLowerCase();
      for (const term of lowTerms) {
        if (!low.includes(term)) {
          ok = false;
          break;
        }
      }
    }
    if (!ok) continue;

    const size = parseInt(line.slice(t1 + 1, t2), 10) || 0;
    const mdate = line.slice(t2 + 1, t3);
    const baseLow = path.basename(full).toLowerCase();
    const baseHits = re ? (re.test(baseLow) ? 1 : 0) : lowTerms.filter((t) => baseLow.includes(t)).length;
    hits.push({ kind: kind === 'D' ? 'dir' : 'file', size, mdate, path: full, baseHits });
  }

  hits.sort((a, b) => b.baseHits - a.baseHits || b.mdate.localeCompare(a.mdate));
  const shown = hits.slice(0, opts.limit);
  const queryMs = Date.now() - t0;

  if (opts.json) {
    console.log(JSON.stringify({ terms: opts.terms, totalHits: hits.length, queryMs, builtAt: meta.builtAt, hits: shown }, null, 2));
    return;
  }
  console.log(`Query "${opts.terms.join(' ')}": ${hits.length} hit(s) (showing ${shown.length})`);
  for (const h of shown) {
    console.log(`  [${h.kind.toUpperCase()}] ${h.mdate}  ${h.path}`);
  }
  const ageHours = (Date.now() - new Date(meta.builtAt).getTime()) / 3600000;
  if (ageHours > 24) {
    console.log(`\nHint: index is ${Math.round(ageHours)}h old; refresh with: node extras/windows/file-index.mjs build`);
  }
}

const [cmd, ...rest] = process.argv.slice(2);
if (cmd === 'build') cmdBuild(rest);
else if (cmd === 'stats') cmdStats(rest);
else if (cmd === 'search') cmdSearch(rest);
else if (cmd && !cmd.startsWith('-')) cmdSearch([cmd, ...rest]);
else {
  console.log('usage: file-index <build|search|stats> ...');
}
