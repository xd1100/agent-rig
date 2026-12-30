#!/usr/bin/env node
/**
 * scan-claims.mjs — Heuristically scans shared memory files for self-claimed evidence tags.
 * Writes only `selfClaim` to `_meta.json`; never overwrites human-verified `evidence`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { resolveMemoryConfig } from './config.mjs';

const CFG = resolveMemoryConfig();
const ROOT = CFG.memoryRoot;
const META = CFG.metaFile;
const WRITE = process.argv.includes('--write');

const EXCLUDE_DIRS = new Set(['_inbox', '.git', 'node_modules']);
const EXCLUDE_FILES = new Set(['_meta.json']);
const STRONG = ['实测', '已验证', '验证通过', '命令输出', '可复现', '复跑', '回归通过', '样例输出'];
const WEAK = ['推断', '估计', '疑似', '推测', '待验证', '未核实', '未验证'];

function walk(dir, rel = '') {
  const out = [];
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch {
    return out;
  }
  for (const name of names) {
    if (EXCLUDE_DIRS.has(name)) continue;
    const abs = path.join(dir, name);
    const r = rel ? `${rel}/${name}` : name;
    let st;
    try {
      st = fs.lstatSync(abs);
    } catch {
      continue;
    }
    if (st.isDirectory()) out.push(...walk(abs, r));
    else if (st.isFile() && !EXCLUDE_FILES.has(r)) out.push({ abs, rel: r, mtime: st.mtimeMs });
  }
  return out;
}

function countOcc(hay, needle) {
  let n = 0;
  let i = 0;
  while ((i = hay.indexOf(needle, i)) !== -1) {
    n++;
    i += needle.length;
  }
  return n;
}

const files = walk(ROOT);
const rows = [];
for (const f of files) {
  let text = '';
  try {
    text = fs.readFileSync(f.abs, 'utf8');
  } catch {
    continue;
  }
  const strong = STRONG.reduce((n, w) => n + countOcc(text, w), 0);
  const weak = WEAK.reduce((n, w) => n + countOcc(text, w), 0);
  let selfClaim = '未核实';
  if (strong >= 2) selfClaim = '实测';
  else if (strong >= 1 && weak === 0) selfClaim = '推断';
  rows.push({ rel: f.rel, mtime: f.mtime, strong, weak, selfClaim });
}

const stats = rows.reduce((m, r) => ((m[r.selfClaim] = (m[r.selfClaim] || 0) + 1), m), {});
console.log(JSON.stringify({ total: rows.length, bySelfClaim: stats }, null, 2));

if (WRITE) {
  let meta;
  try {
    meta = JSON.parse(fs.readFileSync(META, 'utf8'));
  } catch {
    meta = { version: 1, defaults: { evidence: '未核实' }, files: {} };
  }
  meta.files = meta.files || {};
  let added = 0;
  let skipped = 0;
  for (const r of rows) {
    const cur = meta.files[r.rel];
    if (cur && cur.evidence && cur.evidence !== '未核实') {
      skipped++;
      continue;
    }
    meta.files[r.rel] = {
      ...(cur || {}),
      evidence: cur?.evidence || '未核实',
      selfClaim: r.selfClaim,
      selfClaimBasis: `关键词扫描：强信号 ${r.strong} 次、弱信号 ${r.weak} 次（启发式，非复核）`,
      source: cur?.source || '文件自述，未复核',
      date: cur?.date || new Date(r.mtime).toISOString().slice(0, 10),
    };
    added++;
  }
  meta.version = Math.max(meta.version || 1, 2);
  fs.writeFileSync(META, `${JSON.stringify(meta, null, 2)}\n`, 'utf8');
  console.log(JSON.stringify({ wrote: META, added, skippedVerified: skipped }));
}
