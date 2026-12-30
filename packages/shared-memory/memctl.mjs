#!/usr/bin/env node
/**
 * memctl.mjs — Cross-agent shared memory & knowledge base CLI (zero external dependencies).
 *
 * Subcommands:
 *   manifest [--json]
 *   brief [scope] [--max-bytes N]
 *   search <query...> [--scope s] [--k N] [--json]
 *   kb-manifest [--json]
 *   kb-search <query...> [--scope s] [--type t] [--evidence e] [--k N] [--json]
 *   propose [--agent A] --title T --evidence 实测|推断|未核实 --source S [--body B | --body-file F]
 *   lint
 *   constitution [--json]
 *   doctor
 *   pending [--all] [--json]
 *   resolve <inbox-file> [--status merged|rejected|pending-review]
 *   merge <inbox-file> (--as-new | --update) "<rel-path>"
 *   audit [--top N]
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { resolveMemoryConfig } from './config.mjs';
import { ALLOWED_RESOLVE_STATUS, resolveWithinRoot, setFrontmatterStatus } from './security.mjs';

const CFG = resolveMemoryConfig();
const HOME = CFG.memoryRoot;
const KB_HOME = CFG.knowledgeRoot;
const INBOX = CFG.inboxRoot;
const BACKUP_DIR = CFG.backupRoot;
const META_FILE = CFG.metaFile;

const EXCLUDE_FILES = new Set(['_meta.json']);
const EXCLUDE_DIRS = new Set(['_inbox', '.git', 'node_modules', 'backup']);
const KB_EXCLUDE_DIRS = new Set(['.obsidian', '.trash', '.git', 'node_modules', '_templates']);
const KB_EXCLUDE_FILES = new Set(['.sessions.json']);
const KB_MAX_FILE_BYTES = 512 * 1024;

function isBackupFile(name) {
  return /\.bak([._-]|$)/i.test(name) || /~$/i.test(name);
}

function walk(dir, rel = '', excludeDirs = EXCLUDE_DIRS, excludeFiles = EXCLUDE_FILES) {
  const out = [];
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch {
    return out;
  }
  for (const name of names) {
    if (excludeDirs.has(name)) continue;
    const abs = path.join(dir, name);
    const r = rel ? `${rel}/${name}` : name;
    let st;
    try {
      st = fs.lstatSync(abs);
    } catch {
      continue;
    }
    if (st.isDirectory()) out.push(...walk(abs, r, excludeDirs, excludeFiles));
    else if (st.isFile() && !excludeFiles.has(r) && !excludeFiles.has(name) && !isBackupFile(name)) {
      out.push({ abs, rel: r, size: st.size, mtime: st.mtimeMs });
    }
  }
  return out;
}

function stripQuotes(v) {
  const s = String(v || '').trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    return s.slice(1, -1).trim();
  }
  return s;
}

function parseFrontmatter(text) {
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!m) return { hasFrontmatter: false, meta: {}, body: text };
  const meta = {};
  const fmLines = m[1].split(/\r?\n/);
  let currentListKey = '';
  for (const raw of fmLines) {
    const listItem = raw.match(/^\s+-\s+(.*)$/);
    if (listItem && currentListKey) {
      if (!Array.isArray(meta[currentListKey])) meta[currentListKey] = [];
      const val = stripQuotes(listItem[1]);
      if (val) meta[currentListKey].push(val);
      continue;
    }
    currentListKey = '';
    const idx = raw.indexOf(':');
    if (idx <= 0) continue;
    const key = raw.slice(0, idx).trim();
    const valRaw = raw.slice(idx + 1).trim();
    if (!valRaw) {
      meta[key] = [];
      currentListKey = key;
    } else if (valRaw.startsWith('[') && valRaw.endsWith(']')) {
      meta[key] = valRaw
        .slice(1, -1)
        .split(',')
        .map((x) => stripQuotes(x))
        .filter(Boolean);
    } else {
      meta[key] = stripQuotes(valRaw);
    }
  }
  return { hasFrontmatter: true, meta, body: text.slice(m[0].length) };
}

function extractSignature(text) {
  const tail = text.split(/\r?\n/).filter((l) => l.trim()).slice(-10).join('\n');
  const m = tail.match(/【([^】·\r\n]+)·(\d{4}-\d{2}-\d{2})·(实测|推断|未核实)[^】\r\n]*】/);
  if (!m) return { agent: '', updated: '', evidence: '' };
  return { agent: m[1].trim(), updated: m[2].trim(), evidence: m[3].trim() };
}

function readKbDocs() {
  const all = walk(KB_HOME, '', KB_EXCLUDE_DIRS, KB_EXCLUDE_FILES).filter((f) => /\.md$/i.test(f.rel));
  const skippedOversized = [];
  const docs = [];
  for (const f of all) {
    if (f.size > KB_MAX_FILE_BYTES) {
      skippedOversized.push({ rel: f.rel, size: f.size });
      continue;
    }
    let text = '';
    try {
      text = fs.readFileSync(f.abs, 'utf8');
    } catch {
      text = '';
    }
    const { hasFrontmatter, meta, body } = parseFrontmatter(text);
    const sig = extractSignature(body);
    const lines = body.split(/\r?\n/);
    const titleLine = lines.find((l) => /^#\s+/.test(l)) || '';
    const tags = Array.isArray(meta.tags)
      ? meta.tags
      : typeof meta.tags === 'string' && meta.tags
      ? meta.tags.split(/[,，\s]+/).filter(Boolean)
      : [];
    docs.push({
      ...f,
      text: body,
      lines,
      hasFrontmatter,
      title: (typeof meta.title === 'string' && meta.title) || titleLine.replace(/^#\s+/, '').trim() || path.basename(f.rel, '.md'),
      kbMeta: {
        type: typeof meta.type === 'string' ? meta.type : '',
        tags,
        evidence: (typeof meta.evidence === 'string' && meta.evidence) || sig.evidence || '未标注',
        updated: (typeof meta.updated === 'string' && meta.updated) || sig.updated || new Date(f.mtime).toISOString().slice(0, 10),
        agent: (typeof meta.agent === 'string' && meta.agent) || sig.agent || '',
      },
    });
  }
  return { docs, skippedOversized };
}

function loadMeta() {
  try {
    return JSON.parse(fs.readFileSync(META_FILE, 'utf8'));
  } catch {
    return { version: 1, defaults: { evidence: '未核实' }, files: {} };
  }
}

function evidenceOf(rel, meta) {
  const hit = (meta.files || {})[rel];
  if (hit) {
    return {
      evidence: hit.evidence || '未核实',
      selfClaim: hit.selfClaim || '',
      source: hit.source || '',
      date: hit.date || '',
      review: hit.review || null,
      lastReviewed: hit.lastReviewed || '',
    };
  }
  return {
    evidence: (meta.defaults || {}).evidence || '未核实',
    selfClaim: '',
    source: '',
    date: '',
    review: null,
    lastReviewed: '',
  };
}

function tagOf(rel, meta) {
  const e = evidenceOf(rel, meta);
  const claim = e.selfClaim && e.selfClaim !== e.evidence ? `·自称${e.selfClaim}` : '';
  const rv = e.review && e.review.verdict && e.review.verdict !== '准确' ? ` ·⚠${e.review.verdict}` : '';
  return `[${e.evidence}${claim}${rv}${e.date ? ` ${e.date}` : ''}]`;
}

function readDocs() {
  const meta = loadMeta();
  return walk(HOME).map((f) => {
    let text = '';
    try {
      text = fs.readFileSync(f.abs, 'utf8');
    } catch {
      text = '';
    }
    const lines = text.split(/\r?\n/);
    const titleLine = lines.find((l) => /^#\s+/.test(l)) || '';
    return {
      ...f,
      text,
      lines,
      title: titleLine.replace(/^#\s+/, '').trim(),
      ev: evidenceOf(f.rel, meta),
    };
  });
}

function tokens(s) {
  const out = [];
  const t = String(s).toLowerCase();
  const cjkRuns = t.match(/[\u3400-\u9fff]+/g) || [];
  for (const run of cjkRuns) {
    for (let i = 0; i < run.length; i++) {
      out.push({ t: run[i], w: 1 });
      if (i + 1 < run.length) out.push({ t: run.slice(i, i + 2), w: 2 });
    }
  }
  const words = t.match(/[a-z0-9_]{2,}/g) || [];
  for (const w of words) out.push({ t: w, w: 2 });
  return out;
}

function countMap(str) {
  const m = new Map();
  for (const { t, w } of tokens(str)) m.set(t, (m.get(t) || 0) + w);
  return m;
}

function cmdManifest(args) {
  const docs = readDocs();
  const totalBytes = docs.reduce((n, d) => n + d.size, 0);
  const annotated = docs.filter((d) => d.ev.source || d.ev.evidence !== '未核实').length;
  const byDir = new Map();
  for (const d of docs) {
    const top = d.rel.includes('/') ? `${d.rel.split('/')[0]}/` : '(根)';
    const cur = byDir.get(top) || { n: 0, bytes: 0 };
    cur.n++;
    cur.bytes += d.size;
    byDir.set(top, cur);
  }
  if (args.includes('--json')) {
    console.log(
      JSON.stringify(
        {
          root: HOME,
          fileCount: docs.length,
          totalBytes,
          annotated,
          unannotated: docs.length - annotated,
          dirs: [...byDir].map(([k, v]) => ({ dir: k, ...v })),
        },
        null,
        2
      )
    );
    return;
  }
  const meta = loadMeta();
  const lines = [
    `根目录: ${HOME}`,
    `文件数: ${docs.length}   总字节: ${totalBytes}`,
    `证据标注: ${annotated}/${docs.length} 已标注，${docs.length - annotated} 未标注（默认「未核实」）`,
    '',
    '按目录:',
  ];
  for (const [k, v] of [...byDir].sort((a, b) => b[1].bytes - a[1].bytes)) {
    lines.push(`  ${k.padEnd(18)} ${String(v.n).padStart(3)} 个  ${String(v.bytes).padStart(8)} B`);
  }
  lines.push('', '最近更新:');
  for (const d of [...docs].sort((a, b) => b.mtime - a.mtime).slice(0, 8)) {
    lines.push(`  ${new Date(d.mtime).toISOString().slice(0, 10)}  ${d.rel}  ${tagOf(d.rel, meta)}`);
  }
  console.log(lines.join('\n'));
}

function cmdSearch(args) {
  const opts = { scope: '', k: 3, json: false, q: [] };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--scope') opts.scope = args[++i] || '';
    else if (a === '--k') opts.k = parseInt(args[++i], 10) || 3;
    else if (a === '--json') opts.json = true;
    else opts.q.push(a);
  }
  const query = opts.q.join(' ').trim();
  if (!query) {
    console.error('usage: memctl search <query...> [--scope s] [--k N] [--json]');
    process.exit(2);
  }
  let docs = readDocs();
  const cfg = loadMeta();
  const excludes = (cfg.excludeFromSearch || []).filter(Boolean);
  if (excludes.length) {
    docs = docs.filter((d) => !excludes.some((p) => d.rel.startsWith(p)));
  }
  if (opts.scope) {
    const s = opts.scope.toLowerCase();
    docs = docs.filter((d) => d.rel.toLowerCase().includes(s));
  }
  const nDocs = docs.length || 1;

  const df = new Map();
  const maps = docs.map((d) => {
    const titleMap = countMap(d.title);
    const pathMap = countMap(d.rel);
    const bodyMap = countMap(d.text);
    for (const key of new Set([...titleMap.keys(), ...pathMap.keys(), ...bodyMap.keys()])) {
      df.set(key, (df.get(key) || 0) + 1);
    }
    return { d, titleMap, pathMap, bodyMap };
  });

  const qSet = new Map();
  for (const { t, w } of tokens(query)) {
    if (!qSet.has(t)) qSet.set(t, w);
  }

  const scored = [];
  for (const { d, titleMap, pathMap, bodyMap } of maps) {
    let score = 0;
    let matched = 0;
    let titleOrPathHit = false;
    let multiHits = 0;
    let bestLine = '';
    let bestLineScore = 0;
    for (const [t] of qSet) {
      const isMulti = t.length >= 2;
      const idf = Math.log(1 + nDocs / ((df.get(t) || 0) + 1));
      const ti = (titleMap.get(t) || 0) * 6;
      const pi = (pathMap.get(t) || 0) * 6;
      const bi = (bodyMap.get(t) || 0) * (isMulti ? 2 : 0.5);
      const sub = (ti + pi + bi) * idf;
      if (sub > 0) {
        matched++;
        if (isMulti) multiHits++;
        if (isMulti && ti + pi > 0) titleOrPathHit = true;
        score += sub;
      }
    }
    if (matched === 0) continue;
    const norm = Math.max(1, Math.pow(d.size / 2048, 0.25));
    score /= norm;
    const strong = multiHits >= 2 || titleOrPathHit || (multiHits === 1 && score >= 40);
    if (!strong || score < 2) continue;
    for (const line of d.lines) {
      if (!line.trim()) continue;
      const lower = line.toLowerCase();
      let s = 0;
      for (const t of qSet.keys()) if (lower.includes(t)) s++;
      if (s > bestLineScore) {
        bestLineScore = s;
        bestLine = line.trim();
      }
    }
    scored.push({ rel: d.rel, score: Math.round(score * 100) / 100, ev: d.ev, snippet: bestLine.slice(0, 160) });
  }
  scored.sort((a, b) => b.score - a.score);
  const top = scored.slice(0, opts.k);
  if (opts.json) {
    console.log(JSON.stringify({ query, scope: opts.scope, hits: top }, null, 2));
    return;
  }
  if (!top.length) {
    console.log(`查询「${query}」：无命中（空结果）`);
    return;
  }
  console.log(`查询「${query}」  命中 ${top.length} 条：`);
  for (const h of top) {
    console.log('');
    const claim = h.ev.selfClaim && h.ev.selfClaim !== h.ev.evidence ? `·自称${h.ev.selfClaim}` : '';
    const rv = h.ev.review && h.ev.review.verdict && h.ev.review.verdict !== '准确' ? ` ·⚠${h.ev.review.verdict}` : '';
    console.log(`[${h.score}] ${h.rel}  [${h.ev.evidence}${claim}${rv}${h.ev.date ? ` ${h.ev.date}` : ''}]`);
    if (h.ev.review && h.ev.review.findings) console.log(`        复核: ${h.ev.review.findings}`);
    if (h.ev.source) console.log(`        来源: ${h.ev.source}`);
    if (h.snippet) console.log(`        ${h.snippet}`);
  }
}

function cmdBrief(args) {
  const opts = { scope: '', maxBytes: 8000 };
  const rest = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--max-bytes') opts.maxBytes = parseInt(args[++i], 10) || 8000;
    else rest.push(args[i]);
  }
  opts.scope = rest[0] || '';
  const meta = loadMeta();
  const parts = [`# 共享基线 brief（scope=${opts.scope || '全部'}）`, `根: ${HOME}`, '', '## 硬约束（必须遵守）'];

  for (const rel of ['个人/红线.md', 'CONSTITUTION.md']) {
    const abs = path.join(HOME, rel);
    if (fs.existsSync(abs)) {
      parts.push(`<!-- ${rel} ${tagOf(rel, meta)} -->`, fs.readFileSync(abs, 'utf8').trim(), '');
      break;
    }
  }

  parts.push('## 用户画像与偏好');
  for (const rel of ['USER.md', '个人/偏好与习惯.md']) {
    const abs = path.join(HOME, rel);
    if (fs.existsSync(abs)) {
      parts.push(`<!-- ${rel} ${tagOf(rel, meta)} -->`, fs.readFileSync(abs, 'utf8').trim(), '');
    }
  }

  if (opts.scope) {
    const docs = readDocs()
      .filter((d) => (d.rel.startsWith('项目/') || d.rel.startsWith('projects/')) && d.rel.toLowerCase().includes(opts.scope.toLowerCase()))
      .sort((a, b) => b.mtime - a.mtime);
    parts.push(`## 该项目已有结论（${opts.scope}，共 ${docs.length} 份）`);
    if (!docs.length) parts.push('（无匹配文件）');
    for (const d of docs.slice(0, 10)) {
      const firstPara = d.lines.find((l) => l.trim() && !l.startsWith('#') && !l.startsWith('<!--')) || '';
      parts.push(`- ${d.rel} ${tagOf(d.rel, meta)}`);
      if (firstPara) parts.push(`  ${firstPara.trim().slice(0, 120)}`);
    }
    parts.push('');
  }

  parts.push(
    '## 怎么用这个库',
    '- 需要细节：`memctl search "<关键词>" [--scope <项目>]`',
    '- 要贡献结论：`memctl propose --title ... --evidence 实测|推断|未核实 --source ...`（只进收件箱，人工审后合并）'
  );

  let out = parts.join('\n');
  const buf = Buffer.from(out, 'utf8');
  if (buf.length > opts.maxBytes) {
    out = buf.subarray(0, opts.maxBytes).toString('utf8');
    out += `\n\n[TRUNCATED at ${opts.maxBytes} bytes]`;
  }
  console.log(out);
}

function cmdPropose(args) {
  const o = { title: '', evidence: '', source: '', body: '', bodyFile: '', agent: '' };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--title') o.title = args[++i] || '';
    else if (a === '--evidence') o.evidence = args[++i] || '';
    else if (a === '--source') o.source = args[++i] || '';
    else if (a === '--body') o.body = args[++i] || '';
    else if (a === '--body-file') o.bodyFile = args[++i] || '';
    else if (a === '--agent') o.agent = (args[++i] || '').trim();
  }
  if (!o.title || !o.evidence) {
    console.error('usage: memctl propose [--agent A] --title T --evidence 实测|推断|未核实 --source S [--body B | --body-file F]');
    process.exit(2);
  }
  if (!['实测', '推断', '未核实'].includes(o.evidence)) {
    console.error('error: --evidence 只能是 实测 / 推断 / 未核实');
    process.exit(2);
  }
  if (!o.agent) {
    o.agent = 'unknown';
    console.error("提示: 未传 --agent，已按 'unknown' 记录署名（建议传 --agent <你的agent名>）。");
  }
  let body = o.body;
  if (o.bodyFile) {
    if (!fs.existsSync(o.bodyFile)) {
      console.error(`error: --body-file 不存在: ${o.bodyFile}`);
      process.exit(2);
    }
    body = fs.readFileSync(o.bodyFile, 'utf8');
  }
  body = body.trim();
  const today = new Date().toISOString().slice(0, 10);
  if (body && !/【[^】]+·\d{4}-\d{2}-\d{2}·[^】]+】\s*$/.test(body)) {
    body = `${body}\n\n【${o.agent}·${today}·${o.evidence}】`;
  }
  fs.mkdirSync(INBOX, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const slug = o.title.replace(/[\\/:*?"<>|\s]+/g, '-').slice(0, 40);
  const content = [
    '---',
    `title: ${o.title}`,
    `agent: ${o.agent}`,
    `evidence: ${o.evidence}`,
    `source: ${o.source || '(未提供)'}`,
    `date: ${today}`,
    'status: pending-review',
    '---',
    '',
    `# ${o.title}`,
    '',
    body,
    '',
  ].join('\n');

  let file = '';
  for (let seq = 1; seq <= 1000; seq++) {
    const suffix = seq === 1 ? '' : `-${seq}`;
    const candidate = path.join(INBOX, `${stamp}-${slug}${suffix}.md`);
    try {
      fs.writeFileSync(candidate, content, { encoding: 'utf8', flag: 'wx' });
      file = candidate;
      break;
    } catch (err) {
      if (err && err.code === 'EEXIST') continue;
      throw err;
    }
  }
  if (!file) {
    console.error('error: 无法分配唯一收件箱文件名');
    process.exit(1);
  }
  console.log(`已写入收件箱（未改动记忆库）: ${file}`);
}

function cmdLint() {
  const docs = readDocs();
  const missing = docs.filter((d) => !d.ev.source && d.ev.evidence === '未核实');
  console.log(`未标注证据等级: ${missing.length}/${docs.length}`);
  for (const d of missing.slice(0, 40)) console.log(`  ${d.rel}`);
  if (missing.length > 40) console.log(`  ... 还有 ${missing.length - 40} 个`);
  if (!missing.length) console.log('全部已标注 ✅');
}

function cmdConstitution(args) {
  const json = args.includes('--json');
  const candidates = ['个人/红线.md', 'CONSTITUTION.md'];
  const rel = candidates.find((c) => fs.existsSync(path.join(HOME, c)));
  if (!rel) {
    console.error(`error: 找不到红线/宪章文件（检查 ${HOME} 下的 个人/红线.md 或 CONSTITUTION.md）`);
    process.exit(2);
  }
  const abs = path.join(HOME, rel);
  const raw = fs.readFileSync(abs);
  const sha = crypto.createHash('sha256').update(raw).digest('hex');
  const meta = loadMeta();
  const ev = evidenceOf(rel, meta);
  if (json) {
    console.log(JSON.stringify({ rel, bytes: raw.length, sha256: sha, evidence: ev.evidence, text: raw.toString('utf8') }, null, 2));
    return;
  }
  console.log(`# 红线指纹 ${sha.slice(0, 16)}…  ${raw.length} bytes  [${ev.evidence}]`);
  console.log(`# 完整 sha256: ${sha}`);
  console.log('');
  process.stdout.write(raw.toString('utf8'));
}

function cmdDoctor() {
  const rows = [];
  const add = (name, ok, detail) => rows.push({ name, ok, detail });

  add('memory 根目录可读', fs.existsSync(HOME), HOME);

  try {
    const m = JSON.parse(fs.readFileSync(META_FILE, 'utf8'));
    add('_meta.json 可解析', true, `version=${m.version}，条目 ${Object.keys(m.files || {}).length}`);
  } catch (e) {
    add('_meta.json 可解析', false, e.message);
  }

  let frozen = 0;
  const frozenParts = [];
  for (const f of CFG.frozenFiles) {
    const p = path.join(HOME, f);
    if (fs.existsSync(p)) {
      const n = fs.statSync(p).size;
      frozen += n;
      frozenParts.push(`${f} ${n}B`);
    }
  }
  add(
    `常驻冻结层 ≤ ${CFG.frozenMaxBytes} B`,
    frozen <= CFG.frozenMaxBytes,
    `${frozen} B（${frozenParts.join(' + ') || '空'}）`
  );

  let inboxTotal = 0;
  let pendingCount = 0;
  try {
    const mdFiles = fs.readdirSync(INBOX).filter((n) => n.endsWith('.md'));
    inboxTotal = mdFiles.length;
    for (const f of mdFiles) {
      const txt = fs.readFileSync(path.join(INBOX, f), 'utf8');
      const m = txt.match(/^---\r?\n([\s\S]*?)\r?\n---/);
      if (m && /^status:\s*pending-review\s*$/m.test(m[1])) pendingCount++;
    }
  } catch {
    // inbox not created yet is valid
  }
  add('收件箱可读', true, `待审 ${pendingCount} 条（总文件 ${inboxTotal} 条）`);

  const docs = walk(HOME);
  add('记忆库非空', docs.length > 0, `${docs.length} 个文件`);

  // Optional user-configured custom checks (links/files) from workbench.local.json
  for (const chk of CFG.doctorChecks) {
    if (!chk || !chk.label || !chk.path) continue;
    const exists = fs.existsSync(chk.path);
    add(chk.label, exists, exists ? chk.path : `缺失: ${chk.path}`);
  }

  const bad = rows.filter((r) => !r.ok);
  for (const r of rows) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.detail ? `  —  ${r.detail}` : ''}`);
  console.log('');
  console.log(bad.length ? `结果: ${rows.length - bad.length}/${rows.length} 通过，${bad.length} 项失败` : `结果: 全部 ${rows.length} 项通过 ✅`);
  if (bad.length) process.exitCode = 1;
}

function cmdPending(args) {
  const json = args.includes('--json');
  let files = [];
  try {
    files = fs.readdirSync(INBOX).filter((n) => n.endsWith('.md')).sort();
  } catch {
    files = [];
  }
  const items = files.map((f) => {
    const p = path.join(INBOX, f);
    const txt = fs.readFileSync(p, 'utf8');
    const meta = {};
    const m = txt.match(/^---\r?\n([\s\S]*?)\r?\n---/);
    if (m) {
      for (const line of m[1].split(/\r?\n/)) {
        const i = line.indexOf(':');
        if (i > 0) meta[line.slice(0, i).trim()] = line.slice(i + 1).trim();
      }
    }
    return {
      file: f,
      title: meta.title || f,
      evidence: meta.evidence || '?',
      date: meta.date || '?',
      status: meta.status || '',
      bytes: Buffer.byteLength(txt, 'utf8'),
    };
  });
  const open = items.filter((i) => i.status === 'pending-review');
  const done = items.filter((i) => i.status !== 'pending-review');
  if (json) {
    console.log(
      JSON.stringify(
        { inbox: INBOX, count: items.length, pendingCount: open.length, resolvedCount: done.length, items },
        null,
        2
      )
    );
    return;
  }
  if (!items.length) {
    console.log(`收件箱为空（${INBOX}）`);
    return;
  }
  const showAll = args.includes('--all');
  const shown = showAll ? items : open;
  if (!shown.length) {
    console.log(`没有待审条目（${INBOX}）；已处理 ${done.length} 条，加 --all 可看。`);
    return;
  }
  console.log(
    showAll
      ? `共 ${items.length} 条（待审 ${open.length} / 已处理 ${done.length}） —— ${INBOX}`
      : `待审 ${open.length} 条${done.length ? `（另有 ${done.length} 条已处理，--all 可看）` : ''} —— ${INBOX}`
  );
  console.log('');
  for (const it of shown) {
    console.log(`• ${it.title}`);
    console.log(`  ${it.evidence} · ${it.date} · ${it.status} · ${it.bytes} B`);
    console.log(`  ${it.file}`);
  }
}

function cmdResolve(args) {
  const file = args[0] || '';
  let status = 'merged';
  const si = args.indexOf('--status');
  if (si >= 0) {
    status = args[si + 1] || '';
    if (!status || status.startsWith('-')) {
      console.error('error: --status 缺少合法取值（merged | rejected | pending-review）');
      process.exit(2);
    }
  }
  if (!file) {
    console.error('usage: memctl resolve <inbox-file> [--status merged|rejected|pending-review]');
    process.exit(2);
  }
  if (!ALLOWED_RESOLVE_STATUS.has(status)) {
    console.error(`error: 非法状态 "${status}"，仅允许 merged / rejected / pending-review`);
    process.exit(2);
  }
  const safeSrc = resolveWithinRoot(INBOX, file);
  if (!safeSrc) {
    console.error(`error: 非法收件箱路径（禁止路径穿越或绝对路径）: ${file}`);
    process.exit(2);
  }
  const p = safeSrc.abs;
  if (!fs.existsSync(p)) {
    console.error(`error: 收件箱没有这个文件: ${p}`);
    process.exit(2);
  }
  const txt = fs.readFileSync(p, 'utf8');
  fs.writeFileSync(p, setFrontmatterStatus(txt, status), 'utf8');
  console.log(`已标记 ${file} → status: ${status}`);
}

function cmdMerge(args) {
  const file = args[0] || '';
  const ni = args.indexOf('--as-new');
  const ui = args.indexOf('--update');
  const isUpdate = ui >= 0;
  const rel = (isUpdate ? args[ui + 1] : ni >= 0 ? args[ni + 1] : '') || '';
  if (!file || !rel || (ni >= 0 && ui >= 0)) {
    console.error('usage: memctl merge <inbox-file> (--as-new | --update) "projects/demo/note.md"');
    process.exit(2);
  }
  const safeSrc = resolveWithinRoot(INBOX, file);
  if (!safeSrc) {
    console.error(`error: 非法收件箱路径（禁止路径穿越或绝对路径）: ${file}`);
    process.exit(2);
  }
  const src = safeSrc.abs;
  if (!fs.existsSync(src)) {
    console.error(`error: 收件箱没有这个文件: ${src}`);
    process.exit(2);
  }
  const safeDst = resolveWithinRoot(HOME, rel);
  if (!safeDst || EXCLUDE_FILES.has(safeDst.rel)) {
    console.error(`error: 非法记忆目标路径（禁止路径穿越、绝对路径或覆盖元数据）: ${rel}`);
    process.exit(2);
  }
  const normalizedRel = safeDst.rel;
  const dst = safeDst.abs;

  if (!isUpdate && fs.existsSync(dst)) {
    console.error(`error: 目标已存在，--as-new 拒绝覆盖（如需备份后改写既有主题文件，请用 --update）: ${dst}`);
    process.exit(2);
  }
  if (isUpdate && !fs.existsSync(dst)) {
    console.error(`error: 目标不存在，--update 只能更新已有记忆文件（新建请用 --as-new）: ${dst}`);
    process.exit(2);
  }
  if (isUpdate) {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const bakSub = path.join(BACKUP_DIR, 'merge-updates', path.dirname(normalizedRel));
    fs.mkdirSync(bakSub, { recursive: true });
    const bakPath = path.join(bakSub, `${path.basename(normalizedRel)}.bak-${stamp}`);
    fs.copyFileSync(dst, bakPath);
    console.log(`已备份旧版 -> ${bakPath}`);
  }
  const txt = fs.readFileSync(src, 'utf8');
  const m = txt.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  const meta = {};
  let body = txt;
  if (m) {
    for (const line of m[1].split(/\r?\n/)) {
      const i = line.indexOf(':');
      if (i > 0) meta[line.slice(0, i).trim()] = line.slice(i + 1).trim();
    }
    body = m[2];
  }
  const h1 = body.match(/^#\s+(.+)$/m);
  const title = h1 ? h1[1].trim() : meta.title || path.basename(normalizedRel, '.md');
  const rest = h1 ? body.trim().replace(/^#\s+.+\r?\n?/, '') : body.trim();
  const today = new Date().toISOString().slice(0, 10);
  const content =
    `# ${title}\n\n` +
    `> 来源：收件箱提议 \`${file}\`，${today} 主控${isUpdate ? '更新合并' : '合并'}。证据等级：${meta.evidence || '未核实'}。\n\n` +
    `${rest.trim()}\n`;
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.writeFileSync(dst, content, 'utf8');

  const mm = loadMeta();
  mm.files = mm.files || {};
  mm.files[normalizedRel] = {
    ...(mm.files[normalizedRel] || {}),
    evidence: meta.evidence || '未核实',
    source: `收件箱提议${isUpdate ? '更新' : '合并'}：${file}`,
    date: today,
  };
  mm.version = Math.max(mm.version || 1, 3);
  fs.writeFileSync(META_FILE, `${JSON.stringify(mm, null, 2)}\n`, 'utf8');

  fs.writeFileSync(src, setFrontmatterStatus(txt, 'merged'), 'utf8');
  console.log(`已${isUpdate ? '更新' : '合并'} -> ${dst}`);
}

function cmdAudit(args) {
  let topN = 15;
  const ti = args.indexOf('--top');
  if (ti >= 0) topN = parseInt(args[ti + 1], 10) || 15;
  const docs = readDocs();
  const cfg = loadMeta();
  const excludes = (cfg.excludeFromSearch || []).filter(Boolean);
  const rows = docs.map((d) => {
    const t = d.text;
    let score = 0;
    const why = [];
    if (excludes.some((p) => d.rel.startsWith(p))) {
      score -= 4;
      why.push('不参与检索');
    }
    if (/[A-Za-z]:\\/.test(t)) {
      score += 2;
      why.push('绝对路径');
    }
    if (/\b0\.\d+\.\d+/.test(t)) {
      score += 3;
      why.push('版本号');
    }
    if (/计划任务|schtasks|注册表|systemd|crontab/.test(t)) {
      score += 2;
      why.push('计划任务/系统配置');
    }
    if (/判据|怎么判断|验证方法|检测方法/.test(t)) {
      score += 3;
      why.push('判据/验证方法');
    }
    if (/未核实|待验证|待确认/.test(t)) {
      score += 1;
      why.push('自述含待验证');
    }
    if (d.ev.review) {
      score -= 6;
      why.push(`已复核:${d.ev.review.verdict}`);
    } else if (d.ev.evidence === '未核实') {
      score += 1;
      why.push('未复核');
    }
    return { rel: d.rel, score, why, mtime: d.mtime };
  });
  rows.sort((a, b) => b.score - a.score);
  const shown = rows.slice(0, topN);
  console.log(`过期风险排序（共 ${rows.length} 份，显示前 ${shown.length}）`);
  console.log('');
  for (const r of shown) {
    const d = new Date(r.mtime).toISOString().slice(0, 10);
    console.log(`[${String(r.score).padStart(2)}] ${r.rel}`);
    console.log(`     ${d} · ${r.why.join(' / ')}`);
  }
}

function cmdKbManifest(args) {
  const { docs, skippedOversized } = readKbDocs();
  const totalBytes = docs.reduce((n, d) => n + d.size, 0);
  const withFm = docs.filter((d) => d.hasFrontmatter).length;
  const withEv = docs.filter((d) => d.kbMeta.evidence && d.kbMeta.evidence !== '未标注').length;
  const byDir = new Map();
  for (const d of docs) {
    const top = d.rel.includes('/') ? `${d.rel.split('/')[0]}/` : '(根)';
    const cur = byDir.get(top) || { n: 0, bytes: 0 };
    cur.n++;
    cur.bytes += d.size;
    byDir.set(top, cur);
  }
  if (args.includes('--json')) {
    console.log(
      JSON.stringify(
        {
          root: KB_HOME,
          fileCount: docs.length,
          totalBytes,
          withFrontmatter: withFm,
          withEvidence: withEv,
          skippedOversized,
          dirs: [...byDir].map(([k, v]) => ({ dir: k, ...v })),
        },
        null,
        2
      )
    );
    return;
  }
  const lines = [
    `知识库根目录: ${KB_HOME}`,
    `Markdown 文件数: ${docs.length}   总字节: ${totalBytes}`,
    `Frontmatter 覆盖: ${withFm}/${docs.length}   证据标注覆盖: ${withEv}/${docs.length}`,
  ];
  if (skippedOversized.length) {
    lines.push(
      `已跳过超 ${Math.round(KB_MAX_FILE_BYTES / 1024)} KB 文件: ${skippedOversized
        .map((x) => `${x.rel} (${Math.round(x.size / 1024)} KB)`)
        .join(', ')}`
    );
  }
  lines.push('', '按顶层目录:');
  for (const [k, v] of [...byDir].sort((a, b) => b[1].bytes - a[1].bytes)) {
    lines.push(`  ${k.padEnd(28)} ${String(v.n).padStart(3)} 个  ${String(v.bytes).padStart(8)} B`);
  }
  console.log(lines.join('\n'));
}

function cmdKbSearch(args) {
  const opts = { scope: '', type: '', evidence: '', k: 5, json: false, q: [] };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--scope') opts.scope = args[++i] || '';
    else if (a === '--type') opts.type = args[++i] || '';
    else if (a === '--evidence') opts.evidence = args[++i] || '';
    else if (a === '--k') opts.k = parseInt(args[++i], 10) || 5;
    else if (a === '--json') opts.json = true;
    else opts.q.push(a);
  }
  const query = opts.q.join(' ').trim();
  if (!query) {
    console.error('usage: memctl kb-search <query...> [--scope s] [--type t] [--evidence e] [--k N] [--json]');
    process.exit(2);
  }
  const { docs: rawDocs, skippedOversized } = readKbDocs();
  let docs = rawDocs;
  if (opts.scope) docs = docs.filter((d) => d.rel.toLowerCase().includes(opts.scope.toLowerCase()));
  if (opts.type) docs = docs.filter((d) => (d.kbMeta.type || '').toLowerCase() === opts.type.toLowerCase());
  if (opts.evidence) docs = docs.filter((d) => d.kbMeta.evidence === opts.evidence);

  const nDocs = docs.length || 1;
  const df = new Map();
  const maps = docs.map((d) => {
    const titleMap = countMap(`${d.title} ${d.kbMeta.tags.join(' ')}`);
    const pathMap = countMap(d.rel);
    const bodyMap = countMap(d.text);
    for (const key of new Set([...titleMap.keys(), ...pathMap.keys(), ...bodyMap.keys()])) {
      df.set(key, (df.get(key) || 0) + 1);
    }
    return { d, titleMap, pathMap, bodyMap };
  });

  const qSet = new Map();
  for (const { t, w } of tokens(query)) {
    if (!qSet.has(t)) qSet.set(t, w);
  }

  const scored = [];
  for (const { d, titleMap, pathMap, bodyMap } of maps) {
    let score = 0;
    let matched = 0;
    let titleOrPathHit = false;
    let multiHits = 0;
    let bestLine = '';
    let bestLineScore = 0;
    for (const [t] of qSet) {
      const isMulti = t.length >= 2;
      const idf = Math.log(1 + nDocs / ((df.get(t) || 0) + 1));
      const ti = (titleMap.get(t) || 0) * 6;
      const pi = (pathMap.get(t) || 0) * 6;
      const bi = (bodyMap.get(t) || 0) * (isMulti ? 2 : 0.5);
      const sub = (ti + pi + bi) * idf;
      if (sub > 0) {
        matched++;
        if (isMulti) multiHits++;
        if (isMulti && ti + pi > 0) titleOrPathHit = true;
        score += sub;
      }
    }
    if (matched === 0) continue;
    const norm = Math.max(1, Math.pow(d.size / 2048, 0.25));
    score /= norm;
    const strong = multiHits >= 2 || titleOrPathHit || (multiHits === 1 && score >= 40);
    if (!strong || score < 2) continue;
    for (const line of d.lines) {
      if (!line.trim()) continue;
      const lower = line.toLowerCase();
      let s = 0;
      for (const t of qSet.keys()) if (lower.includes(t)) s++;
      if (s > bestLineScore) {
        bestLineScore = s;
        bestLine = line.trim();
      }
    }
    scored.push({
      rel: d.rel,
      abs: d.abs,
      title: d.title,
      score: Math.round(score * 100) / 100,
      meta: d.kbMeta,
      snippet: bestLine.slice(0, 160),
    });
  }
  scored.sort((a, b) => b.score - a.score);
  const top = scored.slice(0, opts.k);
  if (opts.json) {
    console.log(JSON.stringify({ root: KB_HOME, query, scope: opts.scope, type: opts.type, evidence: opts.evidence, skippedOversized, hits: top }, null, 2));
    return;
  }
  if (!top.length) {
    console.log(`知识库查询「${query}」：无命中（空结果）`);
    return;
  }
  console.log(`知识库查询「${query}」（根: ${KB_HOME}）  命中 ${top.length} 条：`);
  for (const h of top) {
    console.log('');
    const metaParts = [h.meta.evidence];
    if (h.meta.type) metaParts.push(h.meta.type);
    if (h.meta.updated) metaParts.push(h.meta.updated);
    console.log(`[${h.score}] ${h.rel}  [${metaParts.join(' · ')}]`);
    if (h.meta.tags && h.meta.tags.length) console.log(`        标签: ${h.meta.tags.join(', ')}`);
    if (h.snippet) console.log(`        ${h.snippet}`);
  }
}

const [cmd, ...args] = process.argv.slice(2);
const table = {
  manifest: cmdManifest,
  brief: cmdBrief,
  search: cmdSearch,
  'kb-manifest': cmdKbManifest,
  'kb-search': cmdKbSearch,
  propose: cmdPropose,
  lint: cmdLint,
  constitution: cmdConstitution,
  doctor: cmdDoctor,
  pending: cmdPending,
  resolve: cmdResolve,
  merge: cmdMerge,
  audit: cmdAudit,
};
if (!table[cmd]) {
  console.error('usage: memctl <manifest|brief|search|kb-manifest|kb-search|propose|lint|constitution|doctor|pending|resolve|merge|audit> ...');
  process.exit(2);
}
table[cmd](args);
