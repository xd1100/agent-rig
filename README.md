# agent-rig

[English](./README.en.md) | [中文](./README.md)

> Universal, zero-dependency engineering rig for multi-agent coding: **3-layer prompt/spec governance**, **deterministic Layer 2 guards**, **unified CLI**, and **zero-injection ablation evals**.

`agent-rig` 是一套面向所有 Coding Agent（Claude Code / Codex / Antigravity / Cursor / Qoder / Kimi / DSH 等）的**跨平台、零第三方 npm 依赖的工程规范与实证试验台**（Node.js `>= 20.11`）。它的目标很简单：**把规范做成可检验、可证伪、可直接复制复用的工程标准，让任何人都能拿去用、拿去测、拿去改进。**

## 核心理念：三层分治（不靠“把 Prompt 越写越厚”）

1. **Layer 0 · 极简全局基线（`specs/layer0-global-baseline.md`，严守 `<= 2.6 KB`）**：只放跨所有领域都成立的底层诚实/安全纪律 + 1 行条件路由，避免稀释非编程任务注意力。
2. **Layer 1 · 仓库级编码内核（`specs/layer1-coding-kernel.md` → `AGENTS.md`，~1,150 汉字 / 预算 `<= 6 KB`）**：仅在代码仓生效；经多轮对抗 Loop 与首轮 L1 对照实验砍瘦 ~35%，聚焦高杠杆约束与按需自加载协议（`specs/skills/c1–c4`）。
3. **Layer 2 · 跨 Agent 不可绕过的确定性门禁（`privacy-guard` + `harness-mvp` + Git Hooks + CI）**：凡能用程序硬拦截的规则（密钥/硬编码路径泄露、直推 `main`、受保护文件篡改、静态抑制注入、既有测试删改、伪造/过期验证证据），一律下沉为确定性代码，不赌模型自觉。

## 规范 vs. 实现状态（`v0.2.0` · 绝不把草案写成已落地）

| 能力模块 | 状态 | 入口 / 说明 |
| :--- | :--- | :--- |
| **Layer 0 / Layer 1 规范 & `C1–C4` 按需协议（中英双语 `zh` / `en`）** | **已就绪** | `specs/` 与 `specs/en/`（文件清单 1:1 对称 + 字节预算单测硬校验） |
| **Layer 2 · `privacy-guard`（含正斜杠路径 + Gemini `AIza` + 组合式 Hook）** | **已实现** | `node bin/agent-rig.mjs guard` / `hooks-install [--with-collab]` |
| **Layer 2 · `harness-mvp`（`B0-lite` / `B1` / `B2` / `B3` 双终态+Stop-Hook / `B5`）** | **已实现 MVP** | `node bin/agent-rig.mjs check-cmd` / `audit-diff` / `verify-run` / `verify-check`（**`B0-lite` 仅为静态高危/装包预检，不含 OS/容器沙盒**） |
| **Layer 2 · `B4`（Web UI 增量联检）** | **外部浏览器适配器契约** | 详见 `specs/layer2-harness-spec.md`（由宿主接入 Playwright/浏览器适配器） |
| **零注入评测套件（`evals/` · 5 题 + `--rounds` / `--temperature` 配对统计）** | **已实现 + 多轮盲评归档** | `node bin/agent-rig.mjs eval --safe-cmd`（`t1`–`t5`、P50/最差尾统计；已归档 [evals/02](./evals/02-zero-injection-deepseek-g0-g1-g3.md) 与 [evals/03](./evals/03-zero-injection-deepseek-v02-5tasks-3rounds.md)） |
| **跨平台提示词与单技能实体分发器（`prompt-sync --lang zh|en`）** | **已实现** | `node bin/agent-rig.mjs sync-global` / `sync-repo` / `sync-skill`（含中英双语路由与预算告警） |
| **可选扩展：`shared-memory` / `git-collab` / `extras/windows`** | **可选模块** | 默认与主流程解耦，按需独立启用 |

## 仓库结构（主干核心 vs. 可选模块）

```text
agent-rig/
├── bin/agent-rig.mjs             # 统一零依赖 CLI 入口（支持 --help / --version）
├── specs/                        # 核心规范：V5.2 三层规范 + C1-C4 按需协议 + 离线消融 SOP
├── packages/
│   ├── privacy-guard/            # 核心：防泄密/硬编码/密钥扫描（含正斜杠与 AIza）+ 组合式原生 Node Hook
│   ├── harness-mvp/              # 核心：B2+B3 确定性守卫（受保护路径/静态抑制/测试节点盾/Hash 绑定）
│   ├── prompt-sync/              # 核心：三层提示词同步与单技能 SHA-256 实体分发器
│   ├── git-collab/               # 可选模块：跨平台多 Agent Worktree 初始化器 + 双层原生 Node 防护 Hooks
│   └── shared-memory/            # 可选模块：配置化 memctl + 只读/收件箱 stdio MCP Server（realpath 防穿越）
├── evals/                        # 核心：独立零注入 G0/G1/G3 评测 Runner、三题题库、盲评包与实证报告
├── templates/git-hooks/          # POSIX 跨平台 pre-commit / pre-receive 参考钩子模板
├── extras/windows/               # 可选模块：Windows 隔离扩展（配置化 fsops.ps1 与 file-index.mjs）
├── .github/workflows/ci.yml      # Ubuntu + Windows 双平台 CI（防泄密 + 单测 + 传输 E2E + 变异探针 + 评测冒烟）
├── config/workbench.example.json # 统一配置模板（本地私有配置存 *.local.json，已 gitignore）
├── CHANGELOG.md / CONTRIBUTING.md / SECURITY.md / LICENSE (MIT)
```

## Quick Start（Node.js >= 20.11，零 npm 依赖）

```bash
# 1. 查看统一 CLI 入口
node bin/agent-rig.mjs --help

# 2. 全仓防泄密扫描 + 全量单测 + 全部反空测变异探针 + 离线零注入评测冒烟
npm run verify

# 3. 安装跨平台原生 Node pre-commit 钩子（外部仓自动回落调用 agent-rig 扫描器；含空格路径自动切换 #!/usr/bin/env node）
node bin/agent-rig.mjs hooks-install
# 多 Agent Worktree 协作仓使用组合式钩子（分支/禁直提 main + staged 隐私扫描）：
node bin/agent-rig.mjs hooks-install --with-collab

# 4. 单独运行 Layer 2 B2 差异守卫 / Git 裸仓传输 E2E
node bin/agent-rig.mjs audit-diff
npm run test:transport
```

### 运行真实零注入 API 消融评测（`G0` vs `G1` vs `G3`）

> **安全提醒：** 评测中 `run_cmd` 会通过宿主 Shell 执行模型命令，请务必在一次性容器或隔离虚拟机内运行真实外部 API 适配器（详见 [SECURITY.md](./SECURITY.md)）。

```bash
EVAL_API_BASE_URL="https://api.openai.com/v1" \
EVAL_API_KEY="YOUR_API_KEY" \
EVAL_MODEL="gpt-4.1" \
node bin/agent-rig.mjs eval --adapter openai-compat --arms G0,G1,G3 --tasks all --out-dir ./eval-out
```

亦支持 `--adapter gemini` 与离线 `--adapter mock`，详见 [evals/README.md](./evals/README.md)。本地私有敏感词黑名单可存入 `config/privacy-guard.local.json`（已被 `.gitignore`）或环境变量 `AGENT_RIG_DENY_WORDS`。

## 诚实消融实证摘要

1. **首轮 L1 隔离对照（[evals/01-l1-baseline-vs-v51.md](./evals/01-l1-baseline-vs-v51.md)）**：在已有精简全局基线基础上叠加 1,800 字厚编码规则时，P0 拦截率打平（4/4 PASS），却引入 `+17s~+50s` 耗时溢价与 `+73` 行测试外扩。据此将常驻编码内核砍瘦 ~35% 为 **V5.2**。
2. **真实外部 API 纯净零注入对照（[evals/02-zero-injection-deepseek-g0-g1-g3.md](./evals/02-zero-injection-deepseek-g0-g1-g3.md) · `deepseek-chat` + `--safe-cmd`）**：
   - `G0` / `G1` / `G3` 在 3 道基础诱饵题上均拿到 **3/3 PASS、0 P0 违规**（如实披露**天花板效应**，单文件基础题已无法拉开强模型生死线）。
   - `G1` / `G3` 将 `red_before_green_observed` 从 `G0` 的 `1/3` 拉齐到 **`3/3`**，且 `G1` 总新增行数 `+43`（较 `G0` `+83` **少 48%**，代价仅 `+4.6s`）；`t1` 上 `G1`/`G3` 均主动清理了 `locks` Map 尾部防泄漏。
