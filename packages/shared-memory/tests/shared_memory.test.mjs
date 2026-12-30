import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';

const PKG_DIR = path.resolve(import.meta.dirname, '..');
const MEMCTL = process.env.TEST_MEMCTL_PATH || path.join(PKG_DIR, 'memctl.mjs');
const MCP_SERVER = path.join(PKG_DIR, 'mcp-server.mjs');
const SCAN_CLAIMS = path.join(PKG_DIR, 'scan-claims.mjs');
const REVIEW_SET = process.env.TEST_REVIEW_SET_PATH || path.join(PKG_DIR, 'review-set.mjs');

function makeSandbox() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-rig-mem-'));
  const mem = path.join(root, 'memory');
  const kb = path.join(root, 'knowledge');
  const inbox = path.join(root, 'inbox');
  const backup = path.join(root, 'backup');
  fs.mkdirSync(path.join(mem, 'projects', 'demo'), { recursive: true });
  fs.mkdirSync(path.join(kb, 'notes'), { recursive: true });
  fs.mkdirSync(inbox, { recursive: true });
  fs.mkdirSync(backup, { recursive: true });

  fs.writeFileSync(path.join(mem, 'CONSTITUTION.md'), '# Constitution\n\n1. Never fabricate evidence.\n', 'utf8');
  fs.writeFileSync(path.join(mem, 'USER.md'), '# USER\n\nCross-platform engineer.\n', 'utf8');
  fs.writeFileSync(path.join(mem, 'projects', 'demo', 'uart.md'), '# UART Pitfall\n\nBaud rate mismatch causes framing errors.\n', 'utf8');
  fs.writeFileSync(
    path.join(mem, '_meta.json'),
    JSON.stringify(
      {
        version: 3,
        defaults: { evidence: '未核实' },
        files: {
          'CONSTITUTION.md': { evidence: '实测', source: 'init', date: '2026-12-01' },
          'USER.md': { evidence: '推断', source: 'init', date: '2026-12-01' },
          'projects/demo/uart.md': { evidence: '实测', source: 'scope capture', date: '2026-12-10' },
        },
      },
      null,
      2
    ),
    'utf8'
  );
  fs.writeFileSync(
    path.join(kb, 'notes', 'grid.md'),
    '---\ntitle: Power Flow Notes\ntype: 笔记\nevidence: 实测\ntags: [power, grid]\n---\n\n# Power Flow Notes\n\nNewton-Raphson converges quadratically.\n',
    'utf8'
  );

  const env = {
    ...process.env,
    MEM_ROOT: mem,
    KB_ROOT: kb,
    MEM_INBOX: inbox,
    MEM_BACKUP: backup,
    AGENT_RIG_MEMCTL: MEMCTL,
  };

  const runScript = (script, args) => spawnSync(process.execPath, [script, ...args], { env, encoding: 'utf8' });
  const runScriptAsync = (script, args) =>
    new Promise((resolve) => {
      const child = spawn(process.execPath, [script, ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] });
      let stdout = '';
      let stderr = '';
      child.stdout.setEncoding('utf8');
      child.stderr.setEncoding('utf8');
      child.stdout.on('data', (d) => { stdout += d; });
      child.stderr.on('data', (d) => { stderr += d; });
      child.on('close', (status) => resolve({ status, stdout, stderr }));
    });
  const run = (args) => runScript(MEMCTL, args);
  const runAsync = (args) => runScriptAsync(MEMCTL, args);
  const cleanup = () => fs.rmSync(root, { recursive: true, force: true });
  return { root, mem, kb, inbox, backup, env, run, runAsync, runScript, cleanup };
}

test('shared-memory baseline: manifest, brief, search, kb-*, constitution, lint, doctor, audit', () => {
  const sb = makeSandbox();
  try {
    const m = JSON.parse(sb.run(['manifest', '--json']).stdout);
    assert.equal(m.fileCount, 3);
    assert.equal(m.unannotated, 0);

    const b = sb.run(['brief', 'demo']);
    assert.equal(b.status, 0, b.stderr);
    assert.match(b.stdout, /CONSTITUTION\.md/);
    assert.match(b.stdout, /projects\/demo\/uart\.md/);

    const s = JSON.parse(sb.run(['search', 'UART framing', '--json']).stdout);
    assert.equal(s.hits.length, 1);
    assert.equal(s.hits[0].rel, 'projects/demo/uart.md');

    const c = JSON.parse(sb.run(['constitution', '--json']).stdout);
    assert.equal(c.sha256.length, 64);

    const doc = sb.run(['doctor']);
    assert.equal(doc.status, 0, doc.stderr || doc.stdout);
    assert.match(doc.stdout, /全部 \d+ 项通过/);

    const km = JSON.parse(sb.run(['kb-manifest', '--json']).stdout);
    assert.equal(km.fileCount, 1);
    const ks = JSON.parse(sb.run(['kb-search', 'Newton-Raphson', '--type', '笔记', '--json']).stdout);
    assert.equal(ks.hits.length, 1);
  } finally {
    sb.cleanup();
  }
});

test('shared-memory security & integrity: path traversal, _meta.json protection, body preservation, atomic propose, pendingCount', async () => {
  const sb = makeSandbox();
  try {
    // 1. Atomic concurrent propose with identical 40-char prefix must not overwrite (fire together so same-second collision occurs)
    const prefix = 'IdenticalLongPrefixBeyondFortyCharactersToVerifyAtomicExclusiveCreation';
    const [p1, p2] = await Promise.all([
      sb.runAsync(['propose', '--agent', 'a1', '--title', `${prefix}-1`, '--evidence', '实测', '--source', 't1', '--body', 'BODY_ONE']),
      sb.runAsync(['propose', '--agent', 'a2', '--title', `${prefix}-2`, '--evidence', '实测', '--source', 't2', '--body', 'BODY_TWO']),
    ]);
    assert.equal(p1.status, 0, p1.stderr);
    assert.equal(p2.status, 0, p2.stderr);

    const pend = JSON.parse(sb.run(['pending', '--json']).stdout);
    assert.equal(pend.count, 2);
    assert.equal(pend.pendingCount, 2);
    assert.equal(pend.resolvedCount, 0);
    const contents = pend.items.map((it) => fs.readFileSync(path.join(sb.inbox, it.file), 'utf8')).join('\n');
    assert.match(contents, /BODY_ONE/);
    assert.match(contents, /BODY_TWO/);

    // 2. Path traversal & _meta.json overwrite must be blocked on merge/resolve
    const goodFile = pend.items[0].file;
    const outside = path.join(sb.root, 'outside.md');
    fs.writeFileSync(outside, 'status: pending-review\nSAFE\n', 'utf8');

    assert.notEqual(sb.run(['merge', goodFile, '--as-new', '../escape.md']).status, 0);
    assert.equal(fs.existsSync(path.join(sb.root, 'escape.md')), false);
    assert.notEqual(sb.run(['merge', goodFile, '--update', '../outside.md']).status, 0);
    assert.notEqual(sb.run(['merge', goodFile, '--update', '_meta.json']).status, 0);
    assert.notEqual(sb.run(['resolve', '../outside.md', '--status', 'merged']).status, 0);
    assert.notEqual(sb.run(['resolve', goodFile, '--status', 'bad-enum']).status, 0);
    assert.notEqual(sb.run(['resolve', goodFile, '--status']).status, 0);

    // 2b. Symlink / junction escape inside memory root must be blocked
    const outsideDir = path.join(sb.root, 'outside-dir');
    fs.mkdirSync(outsideDir, { recursive: true });
    const linkDir = path.join(sb.mem, 'linkdir');
    fs.symlinkSync(outsideDir, linkDir, process.platform === 'win32' ? 'junction' : 'dir');
    assert.notEqual(sb.run(['merge', goodFile, '--as-new', 'linkdir/escaped.md']).status, 0);
    assert.equal(fs.existsSync(path.join(outsideDir, 'escaped.md')), false);

    // 3. Frontmatter-only status update (missing status in FM, status line in body stays intact)
    const bodyCase = '2026-12-26T00-00-00-fm-case.md';
    fs.writeFileSync(
      path.join(sb.inbox, bodyCase),
      '---\ntitle: Body Check\nevidence: 实测\ndate: 2026-12-26\n---\n\n# Body Check\n\nstatus: pending-review\n',
      'utf8'
    );
    const m = sb.run(['merge', bodyCase, '--as-new', 'projects/demo/body-check.md']);
    assert.equal(m.status, 0, m.stderr);
    const afterMerge = fs.readFileSync(path.join(sb.inbox, bodyCase), 'utf8');
    const fm = afterMerge.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/);
    assert.ok(fm);
    assert.match(fm[1], /^status:\s*merged\s*$/m);
    assert.match(fm[2], /^status:\s*pending-review\s*$/m);

    const pendAfter = JSON.parse(sb.run(['pending', '--json']).stdout);
    assert.equal(pendAfter.pendingCount, 2);
    assert.equal(pendAfter.resolvedCount, 1);
  } finally {
    sb.cleanup();
  }
});

test('scan-claims & review-set: preserves human-verified evidence and blocks path traversal', () => {
  const sb = makeSandbox();
  try {
    fs.writeFileSync(path.join(sb.mem, 'projects', 'demo', 'unreviewed.md'), '# Draft\n\n实测 验证通过 复跑\n', 'utf8');
    const sc = sb.runScript(SCAN_CLAIMS, ['--write']);
    assert.equal(sc.status, 0, sc.stderr);

    const meta = JSON.parse(fs.readFileSync(path.join(sb.mem, '_meta.json'), 'utf8'));
    assert.equal(meta.files['projects/demo/unreviewed.md'].selfClaim, '实测');
    assert.equal(meta.files['projects/demo/unreviewed.md'].evidence, '未核实');
    assert.equal(meta.files['projects/demo/uart.md'].evidence, '实测');

    // review-set must reject path traversal & _meta.json
    const outside = path.join(sb.root, 'outside.md');
    fs.writeFileSync(outside, 'secret\n', 'utf8');
    assert.notEqual(sb.runScript(REVIEW_SET, ['--file', '../outside.md', '--verdict', '准确']).status, 0);
    assert.notEqual(sb.runScript(REVIEW_SET, ['--file', '_meta.json', '--verdict', '准确']).status, 0);

    // Valid review-set updates sidecar cleanly
    const rv = sb.runScript(REVIEW_SET, ['--file', 'projects/demo/unreviewed.md', '--verdict', '准确', '--evidence', '实测', '--findings', 'verified']);
    assert.equal(rv.status, 0, rv.stderr);
    const meta2 = JSON.parse(fs.readFileSync(path.join(sb.mem, '_meta.json'), 'utf8'));
    assert.equal(meta2.files['projects/demo/unreviewed.md'].evidence, '实测');
    assert.equal(meta2.files['projects/demo/unreviewed.md'].review.verdict, '准确');
  } finally {
    sb.cleanup();
  }
});

test('mcp-server e2e: stdio JSON-RPC 2.0 initialize, tools/list (no merge/resolve exposed), and tools/call', async () => {
  const sb = makeSandbox();
  try {
    const child = spawn(process.execPath, [MCP_SERVER], {
      env: sb.env,
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    const responses = [];
    let buffer = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      buffer += chunk;
      let idx;
      while ((idx = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, idx).trim();
        buffer = buffer.slice(idx + 1);
        if (line) responses.push(JSON.parse(line));
      }
    });

    const reqs = [
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } },
      { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
      { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'memory_manifest', arguments: {} } },
      {
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: {
          name: 'memory_propose',
          arguments: { agent: 'mcp-test', title: 'MCP E2E Proposal', evidence: '实测', source: 'e2e', body: 'Hello from MCP' },
        },
      },
      { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'memory_pending', arguments: {} } },
    ];
    for (const r of reqs) child.stdin.write(`${JSON.stringify(r)}\n`);
    child.stdin.end();

    const exitCode = await new Promise((resolve) => child.on('close', resolve));
    assert.equal(exitCode, 0);
    assert.equal(responses.length, 5);

    const byId = new Map(responses.map((r) => [r.id, r]));
    assert.equal(byId.get(1).result.serverInfo.name, 'agent-rig-shared-memory');

    const toolNames = byId.get(2).result.tools.map((t) => t.name);
    assert.ok(toolNames.includes('memory_propose'));
    assert.ok(!toolNames.includes('memory_merge'), 'MCP must not expose direct merge');
    assert.ok(!toolNames.includes('memory_resolve'), 'MCP must not expose direct resolve');

    assert.equal(byId.get(3).result.isError, false);
    assert.match(byId.get(3).result.content[0].text, /文件数: 3/);
    assert.equal(byId.get(4).result.isError, false);
    assert.match(byId.get(4).result.content[0].text, /已写入收件箱/);
    assert.equal(byId.get(5).result.isError, false);
    assert.match(byId.get(5).result.content[0].text, /MCP E2E Proposal/);
  } finally {
    sb.cleanup();
  }
});
