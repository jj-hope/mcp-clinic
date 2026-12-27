# Launch Post Drafts

> **Draft only.** Post authentically, answer questions honestly, disclose that you built it, and follow each community's self-promotion rules. Never spam or solicit artificial upvotes/stars.

---

## 1. Show HN (Hacker News)

- **Title**: `Show HN: mcp-clinic – Zero-dependency CLI & MCP server to audit and sync MCP configs`
- **URL**: `https://github.com/jj-hope/mcp-clinic`
- **Body / First Comment**:
  ```text
  Hi HN, I built mcp-clinic to solve a growing annoyance with local MCP setups: after trying Claude Desktop, Claude Code, Cursor, VS Code, Codex CLI, Gemini CLI, Windsurf, and Antigravity, my MCP configs were scattered across JSONC, VS Code's `"servers"` key, and Codex's `config.toml` — with duplicate drifted entries, plaintext API keys sitting in env blocks, and bulky tool schemas eating context tokens before I even asked a question.

  What it does (all 100% local, zero runtime dependencies, Node >= 18):
  - `npx mcp-clinic scan`: finds configs & skills across 8 clients and flags cross-client drift
  - `npx mcp-clinic doctor`: probes stdio (NDJSON & Content-Length) and HTTP/SSE servers, handles Windows `.cmd`/bare `npx` spawning quirks (CVE-2024-27980 / Node 24 EINVAL), and cleans up child processes on timeout
  - `npx mcp-clinic audit --probe --html report.html`: estimates per-tool context token cost (live `tools/list` when `--probe` is set, or config-based estimate otherwise), scans for leaked tokens with always-masked previews, and outputs a single-file offline HTML report
  - `profile save/list/diff/use` & `sync --from ... --to ...`: non-destructive switching & cross-client migration with `--dry-run`, a disabled-server pool so configs round-trip cleanly, and automatic timestamped backups
  - `mcp-clinic serve`: exposes 5 read-mostly tools over Stdio MCP (`switch_profile` defaults to `dryRun: true`) + ships an Agent Skill in `skills/mcp-clinic/SKILL.md`

  It's MIT licensed and still v0.1.0, so token estimation is heuristic (documented as cl100k-approx) and I'd love feedback on client path edge cases, TOML handling, or false positives in secret rules.

  Repo: https://github.com/jj-hope/mcp-clinic
  ```

---

## 2. Reddit (`r/mcp`, `r/ClaudeAI`, `r/cursor`)

- **Title (r/mcp)**: `I built mcp-clinic: a zero-dependency CLI + MCP server to diagnose, audit token bloat & leaked secrets, and sync MCP configs across 8 AI clients`
- **Title (r/ClaudeAI / r/cursor)**: `Built a lightweight local CLI to check MCP server health, token bloat, and sync configs between Claude, Cursor, VS Code, Codex, and more`
- **Body**:
  ```markdown
  If you juggle more than one AI coding tool, keeping MCP configs straight gets messy fast — different file paths per OS, JSONC comments, VS Code using `"servers"` instead of `"mcpServers"`, Codex using `config.toml`, plaintext tokens pasted into configs, and servers silently eating thousands of context tokens.

  I put together **mcp-clinic** (MIT, zero runtime deps, 100% local, zero telemetry) to make this easier:

  - **Scan & drift check**: `npx mcp-clinic scan` across Claude Desktop, Claude Code, Cursor, Windsurf, VS Code, Codex CLI, Gemini CLI, and Antigravity.
  - **Health probe**: `npx mcp-clinic doctor` checks stdio (NDJSON & `Content-Length`) and HTTP/SSE servers, catches Windows bare `npx` issues, and cleans up zombie processes.
  - **Token & secret audit**: `npx mcp-clinic audit --probe --html report.html` shows which servers/tools cost the most context tokens, flags hardcoded keys with masked previews (`ghp_****0099`), and generates a single-file offline HTML report.
  - **Profiles & sync**: `profile save/diff/use` and `sync --from cursor --to vscode` with `--dry-run` and automatic backups (disabled servers are saved to a local pool so switching back restores them).
  - **MCP-native**: also runs as a Stdio MCP server (`mcp-clinic serve`) and includes a ready-to-use `SKILL.md`.

  Repo: https://github.com/jj-hope/mcp-clinic

  Happy to hear what clients, report features, or edge cases you'd like to see next (especially on macOS/Linux).
  ```

---

## 3. V2EX (`/go/create` or `/go/programmer`)

- **Title**: `[开源] mcp-clinic：零依赖本地 MCP 诊断工具（健康检查 / Token 膨胀与密钥审计 / Profile 切换 / 8 客户端同步）`
- **Body**:
  ```markdown
  平时在 Claude Code、Claude Desktop、Cursor、Windsurf、VS Code、Codex CLI、Gemini CLI、Antigravity 之间切来切去，MCP 配置很容易越积越乱：

  - 每个客户端路径、格式都不一样（VS Code 用 `servers`，Codex 用 `config.toml`，有的还带 JSONC 注释）
  - 同名 Server 在不同客户端参数悄悄漂移，或者 Windows 下裸写 `npx` 导致 Node 24 报 `EINVAL`
  - 装了几个 MCP 工具后，还没开始对话就先吃掉几千上万个 context token
  - 顺手把 token / API Key 明文写进 `env` 或 `args`

  所以写了个零运行时依赖、纯本地无遥测的小工具 **mcp-clinic**（MIT）：

  - `npx mcp-clinic scan`：自动扫描 8 个客户端的 MCP 配置与 Skills，检测同名 Server 配置漂移
  - `npx mcp-clinic doctor`：真实探测 Stdio（NDJSON / `Content-Length`）和 HTTP/SSE 连通性，兼容 Windows `.cmd`/裸 `npx` 并自动清理子进程
  - `npx mcp-clinic audit --probe --html report.html`：评估各 Server / 工具的 token 占用、扫描疑似明文密钥（**始终脱敏展示**），导出单文件离线暗色 HTML 报告
  - `profile save/list/diff/use` 与 `sync --from ... --to ...`：支持 `--dry-run` 和自动时间戳备份；停用的 Server 会保存在本地 pool，切回 Profile 不会丢配置
  - 三合一形态：CLI + Stdio MCP Server（`mcp-clinic serve`，`switch_profile` 默认 `dryRun: true`）+ Agent Skill（`skills/mcp-clinic/SKILL.md`）

  项目地址：https://github.com/jj-hope/mcp-clinic

  刚发 v0.1.0，目前 token 估算基于启发式规则（在报告里明确标注为 `cl100k-approx`），欢迎大家提 Issue 反馈各平台路径兼容性和密钥规则误报。
  ```

---

## 4. Linux.do (`开发调优` / `资源荟萃`)

- **Title**: `分享一个刚写的零依赖开源小工具 mcp-clinic：8 大 AI 客户端 MCP 健康检查、Token 审计与配置同步`
- **Body**:
  ```markdown
  如果你同时在用 Claude Desktop / Claude Code / Cursor / Windsurf / VS Code / Codex CLI / Gemini CLI / Antigravity，应该会碰到 MCP 配置散落各处、不好排查、容易泄露密钥、工具 schema 吃爆上下文的问题。

  自己撸了个 **mcp-clinic**（MIT，零运行时依赖，纯本地运行，不上传任何配置）：

  ### 核心功能
  1. **多端扫描 & 漂移检测**：支持上述 8 个客户端，兼容 JSONC 注释与 Codex `config.toml`（写入时保留原有无关配置和注释）。
  2. **真实健康检查**：`doctor` 命令支持 Stdio（NDJSON / `Content-Length`）和 HTTP/SSE 探测，针对 Windows Node 24 下裸 `npx` 的 `EINVAL` 问题做了兼容与告警，超时自动清理进程树。
  3. **Token 膨胀 & 密钥泄露审计**：支持 `--probe` 实时拉取 `tools/list` 计算各工具占用，自动扫描 `env`/`args`/`headers`/`url` 中的常见密钥（预览强制脱敏），并可导出单文件离线暗色 HTML 报告（`--html`）。
  4. **安全 Profile 切换 & 跨客户端同步**：支持 `--dry-run` 预览与自动备份，停用的 Server 不会丢失；支持不同客户端格式互转与 Skills 同步。
  5. **CLI + MCP Server + Agent Skill 三合一**：既能命令行直接跑，也能 `mcp-clinic serve` 接进客户端让 AI 自己体检。

  ### 快速体验
  ```bash
  npx mcp-clinic scan
  npx mcp-clinic doctor
  npx mcp-clinic audit --probe --html report.html
  ```

  GitHub：https://github.com/jj-hope/mcp-clinic

  目前是 v0.1.0，欢迎试用和拍砖，有好用的客户端路径/规则建议也欢迎 PR。
  ```
