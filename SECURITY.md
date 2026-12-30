# Security Policy

## Scope & Design Guarantees

`agent-rig` runs locally with **zero telemetry** and **zero third-party runtime dependencies**:
- **`packages/privacy-guard`**: Scans staged blobs or tracked files for hardcoded absolute user paths (both backslash `\` and forward-slash `/`, including `file:///` URIs), Windows non-system drive paths, private keys/tokens (OpenAI `sk-`, GitHub, AWS, Slack, Bearer, Google/Gemini `AIza`), forbidden filenames, and local custom deny-words before commits or in CI.
- **`packages/shared-memory`**: Enforces lexical + `realpathSync` symlink/junction path confinement, SHA-256 tamper verification, schema validation, and read-only default behavior on frozen memory files. `mcp-server.mjs` never exposes `merge` or `resolve` to MCP clients.
- **`evals/runner.mjs`**: Confines model file tools (`read_file`, `write_file`) strictly to the ephemeral benchmark directory via `realpathSync` boundary checks; API keys are read exclusively from environment variables (`EVAL_API_KEY`) and are never written to `blind-pack.json`, `unblind-key.json`, or logs.
- **`extras/windows/fsops.ps1`**: Defaults to preview-only mode (requires explicit `-Execute`), rejects soft-protected trees without `-AllowProtected`, refuses to overwrite occupied restore targets on `undo`, and logs every action to JSONL.

## Host Shell Execution Warning (`evals/runner.mjs`)

> **WARNING:** While `read_file` and `write_file` are confined to the temporary benchmark directory and all child environments automatically strip `*KEY*`/`*TOKEN*`/`*SECRET*`/`*PASSWORD*`/`*CREDENTIAL*`/`*AUTH*` variables, **`run_cmd` executes via the host shell (`spawnSync(..., { shell: true })`) unless `--safe-cmd` is passed.** Always pass `--safe-cmd` (strict `shell: false` allowlist for `npm test`, `npm run <script>`, `node --test <relative-file>`, `git status`, `git diff`) or run live external API adapters inside a disposable container or isolated VM.

## Reporting a Vulnerability

If you discover a security issue (such as a path-traversal escape, secret-scanner bypass, unsafe hook injection, or quarantine overwrite bug):
1. **Do not** disclose sensitive exploit details or private keys in a public issue.
2. Open a private GitHub Security Advisory (once hosted on GitHub) or contact the maintainers privately with minimal reproduction steps and affected file paths.
3. Include exact Node.js version, OS, and the command/output demonstrating the issue.
