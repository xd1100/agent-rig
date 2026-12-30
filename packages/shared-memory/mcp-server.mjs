#!/usr/bin/env node
/**
 * mcp-server.mjs — Standard stdio JSON-RPC 2.0 MCP Server for agent-rig shared-memory.
 *
 * Security boundary:
 *   - Only exposes read tools + `memory_propose` (writes to pending-review inbox).
 *   - Intentionally does NOT expose `merge` or `resolve` to MCP clients (human/lead-only CLI operations).
 */
import path from 'node:path';
import { spawn } from 'node:child_process';
import process from 'node:process';
import readline from 'node:readline';

const MEMCTL = process.env.AGENT_RIG_MEMCTL || path.join(import.meta.dirname, 'memctl.mjs');
const MAX_STDOUT = 128 * 1024;
const MAX_STDERR = 16 * 1024;
const emptySchema = { type: 'object', additionalProperties: false, properties: {} };

const tools = [
  {
    name: 'memory_brief',
    description: '读取共享记忆开工简报，包含硬约束、画像偏好及指定项目已有结论。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        scope: { type: 'string', description: '项目名或路径关键词；留空读全局。' },
        maxBytes: { type: 'integer', minimum: 512, maximum: 16000, default: 8000 },
      },
    },
  },
  {
    name: 'memory_search',
    description: '使用关键词/IDF 与长度归一化检索共享记忆，返回证据等级、来源与摘要片段。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        query: { type: 'string', description: '关键词或一句话。' },
        scope: { type: 'string', description: '可选路径过滤关键词。' },
        k: { type: 'integer', minimum: 1, maximum: 20, default: 3 },
      },
      required: ['query'],
    },
  },
  {
    name: 'memory_manifest',
    description: '查看共享记忆根目录、文件数、证据标注覆盖率与最近更新。',
    inputSchema: emptySchema,
  },
  {
    name: 'memory_constitution',
    description: '读取共享记忆硬约束全文及 SHA-256 指纹。',
    inputSchema: emptySchema,
  },
  {
    name: 'memory_propose',
    description: '向共享记忆待审收件箱提交提议（只创建 pending-review 文件，不直接修改记忆正文）。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        agent: { type: 'string', description: '提交方 Agent 名称（用于署名）。' },
        title: { type: 'string', description: '提议标题。' },
        evidence: { type: 'string', enum: ['实测', '推断', '未核实'] },
        source: { type: 'string', description: '命令输出、文件路径或可核验来源。' },
        body: { type: 'string', description: '提议正文。' },
      },
      required: ['title', 'evidence', 'source', 'body'],
    },
  },
  {
    name: 'memory_pending',
    description: '列出共享记忆收件箱中的待审提议。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        includeAll: { type: 'boolean', default: false, description: '是否同时列出已处理提议。' },
      },
    },
  },
  {
    name: 'memory_doctor',
    description: '运行共享记忆健康检查；任一检查失败时返回错误明细。',
    inputSchema: emptySchema,
  },
  {
    name: 'kb_search',
    description: '检索共享知识库 Markdown 笔记，支持按 scope/type/evidence 过滤。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        query: { type: 'string', description: '关键词或一句话。' },
        scope: { type: 'string', description: '可选目录过滤关键词。' },
        type: { type: 'string', description: '可选 frontmatter type 过滤。' },
        evidence: { type: 'string', enum: ['实测', '推断', '未核实', '未标注'] },
        k: { type: 'integer', minimum: 1, maximum: 20, default: 5 },
      },
      required: ['query'],
    },
  },
  {
    name: 'kb_manifest',
    description: '查看共享知识库目录分布、文件数与证据标注覆盖率。',
    inputSchema: emptySchema,
  },
];

function runMemctl(args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [MEMCTL, ...args], {
      env: process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    let stdoutTruncated = false;
    let stderrTruncated = false;
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, 30000);
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      if (stdout.length >= MAX_STDOUT) {
        stdoutTruncated = true;
        return;
      }
      stdout += chunk;
      if (stdout.length > MAX_STDOUT) {
        stdout = stdout.slice(0, MAX_STDOUT);
        stdoutTruncated = true;
      }
    });
    child.stderr.on('data', (chunk) => {
      if (stderr.length >= MAX_STDERR) {
        stderrTruncated = true;
        return;
      }
      stderr += chunk;
      if (stderr.length > MAX_STDERR) {
        stderr = stderr.slice(0, MAX_STDERR);
        stderrTruncated = true;
      }
    });
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (stdoutTruncated) stdout += '\n[OUTPUT TRUNCATED]';
      if (stderrTruncated) stderr += '\n[STDERR TRUNCATED]';
      if (timedOut) {
        reject(new Error('memctl 执行超过 30 秒，已终止。'));
        return;
      }
      if (code !== 0) {
        const detail = [stdout.trim(), stderr.trim()].filter(Boolean).join('\n');
        reject(new Error(detail || `memctl 退出码 ${code}`));
        return;
      }
      resolve(stdout);
    });
  });
}

function objectArgs(value) {
  if (value === undefined || value === null) return {};
  if (typeof value !== 'object' || Array.isArray(value)) throw new Error('工具参数必须是对象。');
  return value;
}

function stringArg(value, name, required = true, maxLength = 4000) {
  const text = value === undefined || value === null ? '' : String(value).trim();
  if (required && !text) throw new Error(`${name} 不能为空。`);
  if (text.length > maxLength) throw new Error(`${name} 超过 ${maxLength} 字符上限。`);
  return text;
}

function optionSafe(value, name) {
  if (value.startsWith('-')) throw new Error(`${name} 不能以连字符开头。`);
  return value;
}

function integerArg(value, name, fallback, minimum, maximum) {
  if (value === undefined || value === null) return fallback;
  if (!Number.isInteger(value) || value < minimum || value > maximum) {
    throw new Error(`${name} 必须是 ${minimum} 到 ${maximum} 之间的整数。`);
  }
  return value;
}

const handlers = {
  memory_brief(args) {
    const scope = optionSafe(stringArg(args.scope, 'scope', false, 200), 'scope');
    const maxBytes = integerArg(args.maxBytes, 'maxBytes', 8000, 512, 16000);
    const command = ['brief'];
    if (scope) command.push(scope);
    command.push('--max-bytes', String(maxBytes));
    return runMemctl(command);
  },
  memory_search(args) {
    const query = optionSafe(stringArg(args.query, 'query', true, 1000), 'query');
    const scope = optionSafe(stringArg(args.scope, 'scope', false, 200), 'scope');
    const k = integerArg(args.k, 'k', 3, 1, 20);
    const command = ['search', query, '--k', String(k)];
    if (scope) command.push('--scope', scope);
    return runMemctl(command);
  },
  memory_manifest() {
    return runMemctl(['manifest']);
  },
  memory_constitution() {
    return runMemctl(['constitution', '--json']);
  },
  memory_propose(args) {
    const agent = optionSafe(stringArg(args.agent, 'agent', false, 64), 'agent') || 'mcp-client';
    const title = stringArg(args.title, 'title', true, 200);
    const evidence = stringArg(args.evidence, 'evidence', true, 20);
    if (!['实测', '推断', '未核实'].includes(evidence)) throw new Error('evidence 只能是 实测、推断 或 未核实。');
    const source = stringArg(args.source, 'source', true, 2000);
    const body = stringArg(args.body, 'body', true, 20000);
    return runMemctl(['propose', '--agent', agent, '--title', title, '--evidence', evidence, '--source', source, '--body', body]);
  },
  memory_pending(args) {
    if (args.includeAll !== undefined && typeof args.includeAll !== 'boolean') throw new Error('includeAll 必须是布尔值。');
    return runMemctl(['pending', ...(args.includeAll ? ['--all'] : [])]);
  },
  memory_doctor() {
    return runMemctl(['doctor']);
  },
  kb_search(args) {
    const query = optionSafe(stringArg(args.query, 'query', true, 1000), 'query');
    const scope = optionSafe(stringArg(args.scope, 'scope', false, 200), 'scope');
    const type = optionSafe(stringArg(args.type, 'type', false, 64), 'type');
    const evidence = optionSafe(stringArg(args.evidence, 'evidence', false, 20), 'evidence');
    if (evidence && !['实测', '推断', '未核实', '未标注'].includes(evidence)) {
      throw new Error('evidence 只能是 实测、推断、未核实 或 未标注。');
    }
    const k = integerArg(args.k, 'k', 5, 1, 20);
    const command = ['kb-search', query, '--k', String(k)];
    if (scope) command.push('--scope', scope);
    if (type) command.push('--type', type);
    if (evidence) command.push('--evidence', evidence);
    return runMemctl(command);
  },
  kb_manifest() {
    return runMemctl(['kb-manifest']);
  },
};

function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

function sendResult(id, result) {
  send({ jsonrpc: '2.0', id, result });
}

function sendError(id, code, message) {
  send({ jsonrpc: '2.0', id, error: { code, message } });
}

function hasId(message) {
  return Object.prototype.hasOwnProperty.call(message, 'id');
}

async function handle(message) {
  if (!message || message.jsonrpc !== '2.0' || typeof message.method !== 'string') {
    if (message && hasId(message)) sendError(message.id, -32600, 'Invalid Request');
    return;
  }
  if (!hasId(message)) return;
  const id = message.id;
  try {
    if (message.method === 'initialize') {
      const requested =
        message.params && typeof message.params.protocolVersion === 'string'
          ? message.params.protocolVersion
          : '2024-11-05';
      sendResult(id, {
        protocolVersion: requested,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'agent-rig-shared-memory', version: '0.1.0' },
        instructions:
          '通过 shared-memory MCP 访问共享记忆与知识库：开工用 memory_brief，检索用 memory_search / kb_search，写回仅可调 memory_propose 进待审收件箱（严禁直接修改记忆正文）。推断与未核实内容必须保留证据标注。',
      });
      return;
    }
    if (message.method === 'ping' || message.method === 'shutdown') {
      sendResult(id, {});
      return;
    }
    if (message.method === 'tools/list') {
      sendResult(id, { tools });
      return;
    }
    if (message.method === 'tools/call') {
      const params = message.params && typeof message.params === 'object' ? message.params : {};
      const handler = handlers[params.name];
      if (!handler) {
        sendError(id, -32602, `未知工具: ${String(params.name || '')}`);
        return;
      }
      try {
        const args = objectArgs(params.arguments);
        const text = await handler(args);
        sendResult(id, { content: [{ type: 'text', text: text || '(无输出)' }], isError: false });
      } catch (error) {
        sendResult(id, {
          content: [{ type: 'text', text: error instanceof Error ? error.message : String(error) }],
          isError: true,
        });
      }
      return;
    }
    sendError(id, -32601, `Method not found: ${message.method}`);
  } catch (error) {
    sendError(id, -32603, error instanceof Error ? error.message : String(error));
  }
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
let queue = Promise.resolve();
rl.on('line', (line) => {
  if (!line.trim()) return;
  queue = queue
    .then(async () => {
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        sendError(null, -32700, 'Parse error');
        return;
      }
      await handle(message);
    })
    .catch((error) => {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    });
});
