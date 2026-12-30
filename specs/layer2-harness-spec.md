# Layer 2 · Harness 确定性门禁规范（框架程序硬拦截，不进常规 Prompt）

> 适用对象：Agent 执行引擎 / Sandbox / Git Hook / CI 开发者。核心原则：能由程序确定性拦截的底线一律下沉至此，所有逃生舱仅认**人类只读可信根**（严禁信任 Agent 可写文件或可控工具入参自批），所有 Post-Hook 回滚均锚定**命令前工作区快照 / CoW 层**。启用本层时由宿主框架向 Agent 动态追加 B3 结构化验证提交契约。

### 实现状态（`v0.2.1` · 诚实区分「已落地可执行」与「外部运行环境依赖」）

| 门禁 | 当前状态 | 对应实现路径 / 说明 |
| :--- | :--- | :--- |
| **B0**（容器硬隔离 + `B0-lite` 静态预检） | **已实现 MVP（`B0` + `B0-lite`）** | `packages/harness-mvp/sandbox.mjs`（`sandbox-run`，`--read-only`/`--cap-drop=ALL`/`--network=none`/非 root/密钥剥离；宿主需启动 Docker）+ `extras/sandbox/Dockerfile` + `guard.mjs`（`check-cmd`） |
| **B1**（Read-before-write + 磁盘 SHA-256 守卫） | **已实现 MVP** | `packages/harness-mvp/guard.mjs`（`createReadGuard`；豁免新建文件，拦截盲改与外部篡改后覆盖） |
| **B2**（基建路径、静态抑制与既有测试节点结构盾） | **已实现 MVP** | `packages/harness-mvp/guard.mjs`（`audit-diff`；导出 `detectSuspiciousTestMutations` 供评测探针复用） |
| **B3**（产物 Hash 绑定、双终态与 Stop-Hook） | **已实现 MVP（双终态）** | `packages/harness-mvp/guard.mjs`（`verify-run` / `verify-check --terminal-state COMPLETED|ESCALATED|BLOCKED`）+ `evals/runner.mjs`（`evaluateStopHook`）；`nonzero_blocked` 授权票据留待后续版本 |
| **B4**（Web UI 增量联检） | **已实现确定性评估器 + 采集模板** | `packages/harness-mvp/guard.mjs`（`auditUiTrace` / `ui-check`）+ `extras/browser/playwright-b4-collector.mjs`（核心零依赖，目标前端仓按需装 Playwright 采集） |
| **B5**（4 轮同错指纹两段熔断器） | **已实现 MVP** | `packages/harness-mvp/guard.mjs`（`extractErrorFingerprints` / `createCircuitBreaker`；区分 fail-fast 推进与停滞/复燃，L1 停写 → L2 升级交人） |

| 门禁 | 纵深层与触发时机 | 确定性判定逻辑 | 拦截与逃生舱 |
| :--- | :--- | :--- | :--- |
| **B0. 沙盒隔离与高危/装包预授权** | OS/容器沙盒 + Pre-Hook | (1) 硬隔离仓外路径写入、敏感凭据外发与非白名单外部写端点；专属临时目录 `$SESSION_SCRATCH` 必须建于**无受限祖先目录的独立根路径**（防 Windows/Unix 下 `realpath` 祖先 `stat` 爆 `EPERM`）；(2) 拦截不可逆命令（`rm -rf`/`git push --force`/`git reset --hard`/`git clean -fdx`/`git checkout --`）；(3) 精准二分包安装：仅拦截新增/变更包、非冻结解析及间接装包入口（`python -m pip`/`npx`/`uvx`），放行已跟踪且工作区干净的只读锁文件同步（`npm ci`/`uv sync --frozen`/`pip install -r <clean-tracked-file>` 等） | 未授权执行前硬阻断；人类一次授权联动放行安装命令 + manifest + lockfile（透传 B1/B2） |
| **B1. 快照防盲改/防覆写/防手抄基线** | Pre-Hook + Post-Hook | 守护受版本控制且排除 `.gitignore`/构建/生成目录的手写文件（非 Git 退化守护已有非构建手写文件）；写前校验已读且磁盘 `sha256` 一致；跨区基线拷贝须经确定性拷贝原语并核对哈希（禁模型手抄大文件） | 写前阻断或 Post-Hook 基于快照回滚；新建独立文件与 B0/B2 授权作用域豁免 |
| **B2. 基建、静态抑制与既有测试节点 AST 盾** | 每次编辑或 Shell 完毕后（Post-Hook） | (1) 受保护路径：CI/workflows、Lint/类型/包清单/锁文件（含 `requirements*.txt`/`requirements/**/*.txt`）、规则与钩子文件（`AGENTS.md`/`CLAUDE.md`/`.git/hooks/**`）；(2) 既有测试节点粒度 AST 守护：拦截整测试文件删除、删除/重命名既有测试节点、单测试函数体断言净减、函数内新增早退 `return`/恒真字面量断言/`if False:`/吞 `AssertionError`/`skip`/`only`/`xfail`，及新增静态抑制指令（`@ts-ignore`/`eslint-disable`/`type: ignore`/`noqa`/`nolint`） | 基于快照回滚违规 Diff 并请求人工确认；放行同函数内合法断言值更新与新增断言 |
| **B3. 双终态结构化证据硬绑定与消账** | Stop-Hook（宿主动态注入 `{item, status, command_ref, expect?}`） | **① `COMPLETED` 态**：对所有 `通过` 项验真 `cmd_id` 退出码并剔除空跑；`nonzero_blocked` 仅限持 C4 只读授权且日志命中规则 ID + 紧跟干净 `exit_0` 正例；所有 `exit_0` 与消账 `无法验证` 项须校验最终可执行产出 Hash（含指令型注释）未变；本轮曾失败的既有回归目标须重跑 `exit_0` 或过三硬门槛（单调不可逆锁 + 环境缺失类匹配 + 反 `env -u` 篡改）消账。<br>**② `ESCALATED / BLOCKED` 态**：须持 B5 L2 熔断 / B0-B2 拒绝超时 / 硬阻塞失败 `cmd_id` 三凭证之一，允许保留 `失败` 证据退出并由宿主硬标任务**未完成** | 校验不通过打回；无可执行 Diff 的纯排查免强制提交命令，但仍核验显式声明 `通过` 的命令 |
| **B4. Web UI 强制增量联检门禁** | `COMPLETED` 交付前，改动命中前端页面/样式/路由（非纯文案微调）强制触发 | 有浏览器能力时强制提交 `截图 + 控制台 + 网络` 三元组（禁省略或标 `未执行`）；扣除改前自动采只读基线或人类预置离线端点表，拦截一切新增异常 | 硬禁入参豁免新增 `console.error`/`pageerror`/未捕获异常/`5xx`/静态 `404`；离线拆项物理分离至隔离组件预览；负面 `4xx` 测试须绑正向错误提示 DOM 断言 |
| **B5. 同目标分阶段集合序列两级熔断器** | 每次构建/测试失败后 | 同归一化目标同错误阶段维护最近 4 轮完整错误集合序列 `[S_{t-3}..S_t]`：历史已消退指纹复燃或整集重复，**或**连续 2 轮错误数未降且相邻轮存在未消退指纹交集（放行 fail-fast 直线推进），叠加发散总写轮次上限 | **L1**：冻结写工具，提正交新假设后解冻并清空停滞计次窗与跨 L1 整集比对（保留历史指纹集查复燃）；**L2**：硬中止，以 `ESCALATED / BLOCKED` 交人 |
