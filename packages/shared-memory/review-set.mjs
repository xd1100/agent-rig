#!/usr/bin/env node
/**
 * review-set.mjs — Records human/lead review verdict into `_meta.json` sidecar (never alters memory body).
 * Hardened with resolveWithinRoot path confinement.
 */
import fs from 'node:fs';
import { resolveMemoryConfig } from './config.mjs';
import { resolveWithinRoot } from './security.mjs';

const CFG = resolveMemoryConfig();
const ROOT = CFG.memoryRoot;
const META = CFG.metaFile;
const ALLOWED_VERDICTS = new Set(['准确', '部分过时', '全部过时', '无法判定']);
const ALLOWED_EVIDENCE = new Set(['实测', '推断', '未核实']);

const argv = process.argv.slice(2);
const opt = { file: '', verdict: '', findings: '', evidence: '' };
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === '--file') opt.file = argv[++i] || '';
  else if (a === '--verdict') opt.verdict = argv[++i] || '';
  else if (a === '--findings') opt.findings = argv[++i] || '';
  else if (a === '--evidence') opt.evidence = argv[++i] || '';
}

if (!opt.file || !opt.verdict) {
  console.error('usage: review-set.mjs --file <rel> --verdict <准确|部分过时|全部过时|无法判定> [--findings ...] [--evidence 实测|推断|未核实]');
  process.exit(2);
}
if (!ALLOWED_VERDICTS.has(opt.verdict)) {
  console.error(`error: 非法 verdict "${opt.verdict}"`);
  process.exit(2);
}
if (opt.evidence && !ALLOWED_EVIDENCE.has(opt.evidence)) {
  console.error(`error: 非法 evidence "${opt.evidence}"`);
  process.exit(2);
}

const safe = resolveWithinRoot(ROOT, opt.file);
if (!safe || safe.rel === '_meta.json') {
  console.error(`error: 非法记忆路径（禁止路径穿越、绝对路径或 _meta.json）: ${opt.file}`);
  process.exit(2);
}
if (!fs.existsSync(safe.abs)) {
  console.error(`error: 记忆库里没有这个文件: ${safe.abs}`);
  process.exit(2);
}

let meta;
try {
  meta = JSON.parse(fs.readFileSync(META, 'utf8'));
} catch {
  meta = { version: 2, defaults: { evidence: '未核实' }, files: {} };
}
meta.files = meta.files || {};
const cur = meta.files[safe.rel] || { evidence: '未核实' };
const today = new Date().toISOString().slice(0, 10);
meta.files[safe.rel] = {
  ...cur,
  ...(opt.evidence ? { evidence: opt.evidence } : {}),
  lastReviewed: today,
  review: {
    verdict: opt.verdict,
    findings: opt.findings,
    reviewer: 'lead',
    date: today,
  },
};
meta.version = Math.max(meta.version || 1, 3);
fs.writeFileSync(META, `${JSON.stringify(meta, null, 2)}\n`, 'utf8');
console.log(JSON.stringify({ file: safe.rel, verdict: opt.verdict, date: today }, null, 2));
