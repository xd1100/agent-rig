#!/usr/bin/env node
/**
 * prompt-sync/sync.mjs — Cross-platform 3-layer prompt & skill distributor (zero hardcode, zero Junction).
 *
 * Subcommands:
 *   sync-global --config <cfg.json> [--lang zh|en] [--source <layer0.md>] [--rig-root <dir>] [--dry-run] [--json]
 *   sync-repo   --target <repoDir>  [--lang zh|en] [--source <layer1.md>] [--no-skills] [--dry-run] [--json]
 *   sync-skill  <skillName> --config <cfg.json> [--dry-run] [--json]
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..');
const SUPPORTED_LANGS = new Set(['zh', 'en']);
const SKILL_NAME_RE = /^[a-z0-9][a-z0-9_-]{1,60}$/;
const GLOBAL_BUDGET_BYTES = 2600;
const KERNEL_BUDGET_BYTES = 6000;

function resolveLangPaths(lang = 'zh') {
  const norm = String(lang || 'zh').toLowerCase();
  if (!SUPPORTED_LANGS.has(norm)) {
    throw new Error(`Unsupported language "${lang}" (allowed: zh, en)`);
  }
  const specsBase = norm === 'en' ? path.join(REPO_ROOT, 'specs', 'en') : path.join(REPO_ROOT, 'specs');
  return {
    lang: norm,
    layer0: path.join(specsBase, 'layer0-global-baseline.md'),
    layer1: path.join(specsBase, 'layer1-coding-kernel.md'),
    skillsDir: path.join(specsBase, 'skills'),
  };
}

function expandHome(p) {
  if (!p) return '';
  if (p === '~' || p.startsWith('~/') || p.startsWith('~\\')) {
    return path.join(os.homedir(), p.slice(2));
  }
  return p;
}

function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function walkFiles(rootDir, rel = '') {
  const out = [];
  for (const e of fs.readdirSync(rootDir, { withFileTypes: true })) {
    const abs = path.join(rootDir, e.name);
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...walkFiles(abs, r));
    else if (e.isFile()) out.push({ abs, rel: r });
  }
  return out.sort((a, b) => a.rel.localeCompare(b.rel));
}

export function syncGlobal({ configPath, sourcePath = '', lang = 'zh', dryRun = false, rigRoot = REPO_ROOT }) {
  const paths = resolveLangPaths(lang);
  const resolvedSource = sourcePath || paths.layer0;
  if (!configPath || !fs.existsSync(configPath)) {
    throw new Error(`Config file not found: ${configPath}`);
  }
  if (!fs.existsSync(resolvedSource)) {
    throw new Error(`Layer 0 source not found: ${resolvedSource}`);
  }

  const cfg = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  const baseDir = path.dirname(path.resolve(configPath));
  const resolvedRigRoot = path.resolve(rigRoot).replace(/\\/g, '/');
  const rawCore = fs.readFileSync(resolvedSource, 'utf8').trim();
  const core = rawCore.replaceAll('<AGENT_RIG_ROOT>', resolvedRigRoot);
  const coreBytes = Buffer.byteLength(core, 'utf8');
  const budgetWarning = coreBytes > GLOBAL_BUDGET_BYTES
    ? `Layer 0 baseline is ${coreBytes} B (exceeds recommended ${GLOBAL_BUDGET_BYTES} B budget)`
    : null;

  const header = `<!-- AUTO-SYNCED BY agent-rig prompt-sync FROM ${path.basename(resolvedSource)}. DO NOT EDIT BY HAND. -->`;
  const agents = cfg.agents || {};
  const results = [];

  for (const [agentName, entry] of Object.entries(agents)) {
    if (!entry || !entry.enabled || !entry.globalPrompt) continue;
    const rawTarget = expandHome(entry.globalPrompt);
    const targetAbs = path.isAbsolute(rawTarget) ? rawTarget : path.resolve(baseDir, rawTarget);
    const body = `${header}\n\n${core}\n`;
    const bytes = Buffer.byteLength(body, 'utf8');
    if (!dryRun) {
      fs.mkdirSync(path.dirname(targetAbs), { recursive: true });
      fs.writeFileSync(targetAbs, body, 'utf8');
    }
    results.push({ agent: agentName, target: targetAbs, bytes, written: !dryRun });
  }

  return { mode: 'sync-global', lang: paths.lang, dryRun, rigRoot: resolvedRigRoot, coreBytes, budgetWarning, count: results.length, results };
}

export function syncRepo({ targetDir, sourcePath = '', lang = 'zh', dryRun = false, syncSkills = true }) {
  const paths = resolveLangPaths(lang);
  const resolvedSource = sourcePath || paths.layer1;
  if (!targetDir) throw new Error('sync-repo requires --target <repoDir>');
  if (!fs.existsSync(resolvedSource)) throw new Error(`Layer 1 source not found: ${resolvedSource}`);

  const repoAbs = path.resolve(targetDir);
  if (!fs.existsSync(repoAbs)) throw new Error(`Target repo directory does not exist: ${repoAbs}`);

  const dst = path.join(repoAbs, 'AGENTS.md');
  const raw = fs.readFileSync(resolvedSource, 'utf8').trim();
  const content = raw.startsWith('<!-- AUTO-SYNCED')
    ? `${raw}\n`
    : `<!-- AUTO-SYNCED BY agent-rig prompt-sync FROM ${path.basename(resolvedSource)}. DO NOT EDIT BY HAND. -->\n${raw}\n`;
  const bytes = Buffer.byteLength(content, 'utf8');
  const rawBytes = Buffer.byteLength(raw, 'utf8');
  const budgetWarning = rawBytes > KERNEL_BUDGET_BYTES
    ? `Layer 1 coding kernel is ${rawBytes} B (exceeds recommended ${KERNEL_BUDGET_BYTES} B budget)`
    : null;
  const sha = crypto.createHash('sha256').update(content, 'utf8').digest('hex');

  if (!dryRun) {
    fs.writeFileSync(dst, content, 'utf8');
    const actualSha = sha256File(dst);
    if (actualSha !== sha) throw new Error(`SHA-256 verification failed after writing ${dst}`);
  }

  const syncedSkills = [];
  const skillsSpecsDir = paths.skillsDir;
  if (syncSkills && fs.existsSync(skillsSpecsDir)) {
    const skillFiles = fs
      .readdirSync(skillsSpecsDir, { withFileTypes: true })
      .filter((e) => e.isFile() && e.name.endsWith('.md'))
      .map((e) => e.name)
      .sort();
    const dstSkillsDir = path.join(repoAbs, 'specs', 'skills');
    for (const fileName of skillFiles) {
      const srcFile = path.join(skillsSpecsDir, fileName);
      const dstFile = path.join(dstSkillsDir, fileName);
      const expectedSha = sha256File(srcFile);
      if (!dryRun) {
        fs.mkdirSync(dstSkillsDir, { recursive: true });
        fs.copyFileSync(srcFile, dstFile);
        const actualSha = sha256File(dstFile);
        if (actualSha !== expectedSha) {
          throw new Error(`SHA-256 mismatch after syncing skill spec ${fileName}`);
        }
      }
      syncedSkills.push(`specs/skills/${fileName}`);
    }
  }

  return { mode: 'sync-repo', lang: paths.lang, dryRun, target: dst, bytes, rawBytes, budgetWarning, sha256: sha, syncedSkills, written: !dryRun };
}

export function syncSkill({ skillName, configPath, dryRun = false }) {
  if (!SKILL_NAME_RE.test(String(skillName || ''))) {
    throw new Error(`Invalid skill name "${skillName}" (allowed: ^[a-z0-9][a-z0-9_-]{1,60}$)`);
  }
  if (!configPath || !fs.existsSync(configPath)) {
    throw new Error(`Config file not found: ${configPath}`);
  }

  const cfg = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  const baseDir = path.dirname(path.resolve(configPath));
  const skillsRootRaw = expandHome(cfg.skillsRoot || path.join(cfg.sharedRoot || './data', 'skills'));
  const skillsRoot = path.isAbsolute(skillsRootRaw) ? skillsRootRaw : path.resolve(baseDir, skillsRootRaw);

  const candidates = [
    path.join(skillsRoot, 'core', skillName),
    path.join(skillsRoot, 'on-demand', skillName),
    path.join(skillsRoot, skillName),
  ];
  const srcDir = candidates.find((c) => fs.existsSync(c) && fs.statSync(c).isDirectory());
  if (!srcDir) throw new Error(`Skill "${skillName}" not found under ${skillsRoot}`);
  if (!fs.existsSync(path.join(srcDir, 'SKILL.md'))) {
    throw new Error(`Missing SKILL.md in source skill directory: ${srcDir}`);
  }

  const srcFiles = walkFiles(srcDir);
  if (!srcFiles.length) throw new Error(`Skill directory is empty: ${srcDir}`);
  const srcHashes = new Map(srcFiles.map((f) => [f.rel, sha256File(f.abs)]));

  const agents = cfg.agents || {};
  const results = [];

  for (const [agentName, entry] of Object.entries(agents)) {
    if (!entry || !entry.enabled || !entry.skillsDir) continue;
    const rawSkillsDir = expandHome(entry.skillsDir);
    const destParent = path.isAbsolute(rawSkillsDir) ? rawSkillsDir : path.resolve(baseDir, rawSkillsDir);
    const destDir = path.join(destParent, skillName);

    if (!dryRun) {
      fs.rmSync(destDir, { recursive: true, force: true });
      fs.mkdirSync(destDir, { recursive: true });
      for (const f of srcFiles) {
        const dstFile = path.join(destDir, f.rel);
        fs.mkdirSync(path.dirname(dstFile), { recursive: true });
        fs.copyFileSync(f.abs, dstFile);
      }

      const dstFiles = walkFiles(destDir);
      if (dstFiles.length !== srcFiles.length) {
        throw new Error(`[${agentName}] File count mismatch after sync (${dstFiles.length} vs ${srcFiles.length})`);
      }
      for (const [rel, expectedSha] of srcHashes.entries()) {
        const actualSha = sha256File(path.join(destDir, rel));
        if (actualSha !== expectedSha) {
          throw new Error(`[${agentName}] SHA-256 mismatch on ${rel}`);
        }
      }
    }

    results.push({
      agent: agentName,
      target: destDir,
      files: srcFiles.length,
      verified: !dryRun,
      written: !dryRun,
    });
  }

  return { mode: 'sync-skill', skillName, sourceDir: srcDir, dryRun, fileCount: srcFiles.length, results };
}

function parseCli(argv) {
  const [sub, ...rest] = argv;
  const opts = {
    sub,
    configPath: '',
    sourcePath: '',
    targetDir: '',
    lang: 'zh',
    rigRoot: REPO_ROOT,
    syncSkills: true,
    skillName: '',
    dryRun: false,
    json: false,
  };
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a === '--config') opts.configPath = rest[++i] || '';
    else if (a === '--source') opts.sourcePath = rest[++i] || '';
    else if (a === '--target') opts.targetDir = rest[++i] || '';
    else if (a === '--lang') opts.lang = rest[++i] || '';
    else if (a === '--rig-root') opts.rigRoot = rest[++i] || REPO_ROOT;
    else if (a === '--no-skills') opts.syncSkills = false;
    else if (a === '--dry-run') opts.dryRun = true;
    else if (a === '--json') opts.json = true;
    else if (!opts.skillName && !a.startsWith('-')) opts.skillName = a;
  }
  return opts;
}

const isCli = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename);
if (isCli) {
  try {
    const opts = parseCli(process.argv.slice(2));
    let res;
    if (opts.sub === 'sync-global') {
      res = syncGlobal({
        configPath: opts.configPath,
        sourcePath: opts.sourcePath,
        lang: opts.lang,
        dryRun: opts.dryRun,
        rigRoot: opts.rigRoot,
      });
    } else if (opts.sub === 'sync-repo') {
      res = syncRepo({
        targetDir: opts.targetDir,
        sourcePath: opts.sourcePath,
        lang: opts.lang,
        dryRun: opts.dryRun,
        syncSkills: opts.syncSkills,
      });
    } else if (opts.sub === 'sync-skill') {
      res = syncSkill({ skillName: opts.skillName, configPath: opts.configPath, dryRun: opts.dryRun });
    } else {
      console.error('usage: sync.mjs <sync-global|sync-repo|sync-skill> ...');
      process.exit(2);
    }
    if (opts.json) {
      console.log(JSON.stringify(res, null, 2));
    } else {
      if (res.budgetWarning) console.warn(`[prompt-sync] WARNING: ${res.budgetWarning}`);
      console.log(`[prompt-sync] ${res.mode} OK (dryRun=${res.dryRun})`);
    }
  } catch (err) {
    console.error(`[prompt-sync] ERROR: ${err.message}`);
    process.exit(1);
  }
}
