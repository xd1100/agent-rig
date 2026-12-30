/**
 * config.mjs — Zero-hardcode, cross-platform path configuration resolver for shared-memory.
 *
 * Resolution precedence (highest to lowest):
 *   1. Environment variables: MEM_ROOT, KB_ROOT (or DSH_KB_ROOT), MEM_INBOX, MEM_BACKUP
 *   2. Local config file pointed to by AGENT_RIG_CONFIG or <cwd>/config/workbench.local.json
 *   3. Safe cross-platform defaults under <cwd>/data/{memory,knowledge,inbox,backup}
 */
import fs from 'node:fs';
import path from 'node:path';

function loadJsonIfExists(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

export function resolveMemoryConfig(cwd = process.cwd()) {
  const cfgPath = process.env.AGENT_RIG_CONFIG
    ? path.resolve(cwd, process.env.AGENT_RIG_CONFIG)
    : path.join(cwd, 'config', 'workbench.local.json');
  const raw = loadJsonIfExists(cfgPath) || {};
  const sharedRoot = raw.sharedRoot ? path.resolve(cwd, raw.sharedRoot) : path.join(cwd, 'data');
  const memCfg = raw.sharedMemory || {};

  const memoryRoot = path.resolve(
    cwd,
    process.env.MEM_ROOT || memCfg.memoryRoot || path.join(sharedRoot, 'memory')
  );
  const knowledgeRoot = path.resolve(
    cwd,
    process.env.KB_ROOT || process.env.DSH_KB_ROOT || memCfg.knowledgeRoot || path.join(sharedRoot, 'knowledge')
  );
  const inboxRoot = path.resolve(
    cwd,
    process.env.MEM_INBOX || memCfg.inboxRoot || path.join(sharedRoot, 'inbox')
  );
  const backupRoot = path.resolve(
    cwd,
    process.env.MEM_BACKUP || memCfg.backupRoot || path.join(sharedRoot, 'backup')
  );

  const doctorChecks = Array.isArray(memCfg.doctorChecks) ? memCfg.doctorChecks : [];
  const frozenFiles = Array.isArray(memCfg.frozenFiles) ? memCfg.frozenFiles : ['MEMORY.md', 'USER.md'];
  const frozenMaxBytes = Number.isInteger(memCfg.frozenMaxBytes) ? memCfg.frozenMaxBytes : 4096;

  return {
    sharedRoot,
    memoryRoot,
    knowledgeRoot,
    inboxRoot,
    backupRoot,
    metaFile: path.join(memoryRoot, '_meta.json'),
    doctorChecks,
    frozenFiles,
    frozenMaxBytes,
  };
}
