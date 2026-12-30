import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const PKG_DIR = path.resolve(import.meta.dirname, '..');
const SYNC_CLI = process.env.TEST_PROMPT_SYNC_PATH || path.join(PKG_DIR, 'sync.mjs');

function runSync(args) {
  return spawnSync(process.execPath, [SYNC_CLI, ...args], { encoding: 'utf8' });
}

test('prompt-sync: sync-global respects --dry-run, writes AUTO-SYNCED enabled targets only, and warns over 2600 B budget', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-rig-psync-'));
  try {
    const cfgPath = path.join(tmp, 'cfg.json');
    const claudeOut = path.join(tmp, 'out', 'CLAUDE.md');
    const codexOut = path.join(tmp, 'out', 'AGENTS.md');
    const disabledOut = path.join(tmp, 'out', 'DISABLED.md');

    fs.writeFileSync(
      cfgPath,
      JSON.stringify({
        agents: {
          claude: { enabled: true, globalPrompt: claudeOut },
          codex: { enabled: true, globalPrompt: codexOut },
          disabledOne: { enabled: false, globalPrompt: disabledOut },
        },
      }),
      'utf8'
    );

    // Dry-run must NOT create any output file
    const dry = runSync(['sync-global', '--config', cfgPath, '--dry-run', '--json']);
    assert.equal(dry.status, 0, dry.stderr);
    assert.equal(fs.existsSync(claudeOut), false, 'dry-run must not write files');

    // Real sync writes only enabled agents with AUTO-SYNCED header and resolves <AGENT_RIG_ROOT>
    const real = runSync(['sync-global', '--config', cfgPath, '--rig-root', '/opt/agent-rig', '--json']);
    assert.equal(real.status, 0, real.stderr);
    const data = JSON.parse(real.stdout);
    assert.equal(data.count, 2);
    assert.equal(data.budgetWarning, null);
    assert.ok(fs.existsSync(claudeOut));
    assert.ok(fs.existsSync(codexOut));
    assert.equal(fs.existsSync(disabledOut), false);
    const claudeContent = fs.readFileSync(claudeOut, 'utf8');
    assert.match(claudeContent, /AUTO-SYNCED/);
    assert.doesNotMatch(claudeContent, /<AGENT_RIG_ROOT>/, 'must resolve <AGENT_RIG_ROOT> placeholder');
    assert.match(claudeContent, /\/opt\/agent-rig\/specs\/layer1-coding-kernel\.md/);

    // Oversized baseline triggers budgetWarning
    const bigSrc = path.join(tmp, 'big-layer0.md');
    fs.writeFileSync(bigSrc, 'X'.repeat(3000), 'utf8');
    const over = runSync(['sync-global', '--config', cfgPath, '--source', bigSrc, '--dry-run', '--json']);
    assert.equal(over.status, 0);
    assert.ok(JSON.parse(over.stdout).budgetWarning, 'must warn when Layer 0 exceeds 2600 B');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('prompt-sync: sync-repo writes AGENTS.md with SHA-256 verification and sync-skill blocks traversal & copies files cleanly', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-rig-skill-'));
  try {
    const repoDir = path.join(tmp, 'my-repo');
    fs.mkdirSync(repoDir, { recursive: true });
    const repoRes = runSync(['sync-repo', '--target', repoDir, '--json']);
    assert.equal(repoRes.status, 0, repoRes.stderr);
    const repoData = JSON.parse(repoRes.stdout);
    assert.equal(repoData.budgetWarning, null, 'default Layer 1 kernel must fit budget');
    assert.ok(repoData.syncedSkills.includes('specs/skills/c1-state-invariants.md'));
    assert.ok(fs.existsSync(path.join(repoDir, 'AGENTS.md')));
    assert.ok(fs.existsSync(path.join(repoDir, 'specs', 'skills', 'c1-state-invariants.md')));
    assert.ok(fs.existsSync(path.join(repoDir, 'specs', 'skills', 'c4-infra-hardening.md')));
    assert.match(fs.readFileSync(path.join(repoDir, 'AGENTS.md'), 'utf8'), /AUTO-SYNCED/);

    // --no-skills skips copying specs/skills
    const noSkillDir = path.join(tmp, 'no-skill-repo');
    fs.mkdirSync(noSkillDir, { recursive: true });
    const noSkillRes = runSync(['sync-repo', '--target', noSkillDir, '--no-skills', '--json']);
    assert.equal(noSkillRes.status, 0, noSkillRes.stderr);
    assert.equal(JSON.parse(noSkillRes.stdout).syncedSkills.length, 0);
    assert.equal(fs.existsSync(path.join(noSkillDir, 'specs', 'skills')), false);

    // Oversized Layer 1 kernel triggers budgetWarning
    const bigKernel = path.join(tmp, 'big-kernel.md');
    fs.writeFileSync(bigKernel, 'K'.repeat(7000), 'utf8');
    const overKernel = runSync(['sync-repo', '--target', repoDir, '--source', bigKernel, '--dry-run', '--json']);
    assert.equal(overKernel.status, 0, overKernel.stderr);
    assert.ok(JSON.parse(overKernel.stdout).budgetWarning, 'must warn when Layer 1 exceeds 6000 B');

    // Prepare skill source + config
    const skillsRoot = path.join(tmp, 'skills');
    const skillDir = path.join(skillsRoot, 'on-demand', 'demo-skill');
    fs.mkdirSync(path.join(skillDir, 'refs'), { recursive: true });
    fs.writeFileSync(path.join(skillDir, 'SKILL.md'), '# Demo Skill\n', 'utf8');
    fs.writeFileSync(path.join(skillDir, 'refs', 'guide.md'), 'Ref body\n', 'utf8');

    const agySkills = path.join(tmp, 'agy-skills');
    const cfgPath = path.join(tmp, 'cfg.json');
    fs.writeFileSync(
      cfgPath,
      JSON.stringify({
        skillsRoot,
        agents: { agy: { enabled: true, skillsDir: agySkills } },
      }),
      'utf8'
    );

    // Invalid / traversal skill names must be rejected
    assert.notEqual(runSync(['sync-skill', '../evil', '--config', cfgPath]).status, 0);
    assert.notEqual(runSync(['sync-skill', 'BadUpper', '--config', cfgPath]).status, 0);

    // Dry-run must not write skill files
    const drySkill = runSync(['sync-skill', 'demo-skill', '--config', cfgPath, '--dry-run', '--json']);
    assert.equal(drySkill.status, 0, drySkill.stderr);
    assert.equal(fs.existsSync(path.join(agySkills, 'demo-skill')), false);

    // Real sync copies entity files (not symlink) and verifies SHA-256
    const realSkill = runSync(['sync-skill', 'demo-skill', '--config', cfgPath, '--json']);
    assert.equal(realSkill.status, 0, realSkill.stderr);
    const copiedDir = path.join(agySkills, 'demo-skill');
    assert.equal(fs.lstatSync(copiedDir).isSymbolicLink(), false, 'must copy real files, never symlink/junction');
    assert.equal(fs.readFileSync(path.join(copiedDir, 'refs', 'guide.md'), 'utf8'), 'Ref body\n');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('prompt-sync: --lang en routes Layer 0/1 and English skills cleanly with exact zh/en symmetry & byte budgets', () => {
  const repoRoot = path.resolve(PKG_DIR, '..', '..');
  const zhSkills = fs.readdirSync(path.join(repoRoot, 'specs', 'skills')).filter((f) => f.endsWith('.md')).sort();
  const enSkills = fs.readdirSync(path.join(repoRoot, 'specs', 'en', 'skills')).filter((f) => f.endsWith('.md')).sort();
  assert.deepEqual(enSkills, zhSkills, 'specs/en/skills/ must have exact 1:1 filename parity with specs/skills/');

  const enLayer0Bytes = fs.statSync(path.join(repoRoot, 'specs', 'en', 'layer0-global-baseline.md')).size;
  const enLayer1Bytes = fs.statSync(path.join(repoRoot, 'specs', 'en', 'layer1-coding-kernel.md')).size;
  assert.ok(enLayer0Bytes <= 2600, `EN Layer 0 exceeds 2600 B (${enLayer0Bytes})`);
  assert.ok(enLayer1Bytes <= 6000, `EN Layer 1 exceeds 6000 B (${enLayer1Bytes})`);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-rig-psync-en-'));
  try {
    const outGlobal = path.join(tmp, 'CLAUDE.md');
    const cfgPath = path.join(tmp, 'cfg.json');
    fs.writeFileSync(cfgPath, JSON.stringify({ agents: { claude: { enabled: true, globalPrompt: outGlobal } } }), 'utf8');

    const gRes = runSync(['sync-global', '--config', cfgPath, '--lang', 'en', '--rig-root', '/opt/agent-rig', '--json']);
    assert.equal(gRes.status, 0, gRes.stderr);
    const gData = JSON.parse(gRes.stdout);
    assert.equal(gData.lang, 'en');
    assert.equal(gData.budgetWarning, null);
    const gBody = fs.readFileSync(outGlobal, 'utf8');
    assert.match(gBody, /\/opt\/agent-rig\/specs\/en\/layer1-coding-kernel\.md/);
    assert.doesNotMatch(gBody, /<AGENT_RIG_ROOT>/);

    const repoDir = path.join(tmp, 'en-repo');
    fs.mkdirSync(repoDir, { recursive: true });
    const rRes = runSync(['sync-repo', '--target', repoDir, '--lang', 'en', '--json']);
    assert.equal(rRes.status, 0, rRes.stderr);
    const rData = JSON.parse(rRes.stdout);
    assert.equal(rData.lang, 'en');
    assert.equal(rData.budgetWarning, null);
    assert.match(fs.readFileSync(path.join(repoDir, 'AGENTS.md'), 'utf8'), /AI Software Engineering Kernel/);
    const syncedC1 = fs.readFileSync(path.join(repoDir, 'specs', 'skills', 'c1-state-invariants.md'), 'utf8');
    assert.match(syncedC1, /Dual-Layer Invariant Protocol/);

    // Invalid language must fail non-zero
    const badLang = runSync(['sync-repo', '--target', repoDir, '--lang', 'fr']);
    assert.notEqual(badLang.status, 0);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
