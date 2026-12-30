# `extras/windows/` · Windows 安全运维扩展工具

本目录遵循路线 C 隔离原则，仅存放面向 Windows 环境的运维工具（不影响跨平台主仓 `packages/*` 在 macOS / Linux 上的运行）：

1. **`fsops.ps1`**（PowerShell 7+）：面向 AI Agent 的安全文件操作器。
   - 默认只预览，显式传 `-Execute` 才真动；
   - 删除 = 移入隔离区（同盘改路径零拷贝，附带 `journal.jsonl` 与批次内 `_fsops-manifest.jsonl`），支持整批 `undo` 且绝不覆盖原位置已有文件；
   - 跨盘移动 = `robocopy` 复制 → 核对文件数/总字节 → 原件进隔离区（从不隐式删源）；
   - 拒绝经过 Junction/符号链接路径，支持通过 `FSOPS_CONFIG` JSON 自定义 `hardExact` / `hardTree` / `softTree` 保护区。
2. **`file-index.mjs`**（Node.js >= 20）：零后台常驻、零 UAC 的离线文件/目录索引与多关键词检索器。
   - 支持 `--roots <dir1,dir2>` 或配置文件自定义扫描范围与额外浅层跳过目录，完全零个人路径或私有软件名硬编码。
