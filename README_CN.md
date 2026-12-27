<div align="center">

# mcp-clinic

**零依赖本地 MCP 诊断体检仪 —— 一键管理 8 大 AI 客户端的 MCP 配置。**

扫描配置漂移、探测真实健康度、审计 Context Token 膨胀与明文密钥泄露、安全切换 Profile、跨客户端同步 —— **纯本地运行、零遥测、零运行时依赖。**

[![CI](https://github.com/jj-hope/mcp-clinic/actions/workflows/ci.yml/badge.svg)](https://github.com/jj-hope/mcp-clinic/actions/workflows/ci.yml)
[![Node.js >= 18](https://img.shields.io/badge/node-%3E%3D18.0.0-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Zero Runtime Deps](https://img.shields.io/badge/runtime%20deps-0-success)](package.json)
[![MCP Native](https://img.shields.io/badge/MCP-native-6f42c1)](https://modelcontextprotocol.io/)
[![jj-hope/mcp-clinic MCP server](https://glama.ai/mcp/servers/jj-hope/mcp-clinic/badges/score.svg)](https://glama.ai/mcp/servers/jj-hope/mcp-clinic)

[English](README.md) | **简体中文**

</div>

[![Indexed on TensorBlock MCP Index](https://mcp-index.tensorblock.co/v1/servers/github-jj-hope-mcp-clinic-0d1718c3/badge.svg)](https://www.tensorblock.co/mcp/servers/github-jj-hope-mcp-clinic-0d1718c3)

<p align="center">
  <img src="docs/assets/terminal-preview.png" alt="mcp-clinic 终端输出预览（scan 与 audit）" width="100%" />
</p>

<p align="center">
  <img src="docs/assets/report-preview.png" alt="mcp-clinic 单文件离线 HTML 审计报告预览" width="100%" />
</p>

---

## 为什么需要 mcp-clinic？

同时使用多个 AI 编程客户端时，本地 MCP 配置很容易失控：

- **格式与路径分散**：部分文件含 JSONC 注释；VS Code 使用 `"servers"` 而不是 `"mcpServers"`；Codex CLI 使用 `config.toml`。
- **同名配置悄悄漂移**：同一个 Server 在不同客户端里的命令、参数或 URL 不一致，排查费时。
- **Windows 启动踩坑**：裸写 `npx` 在 Node 24+ 下容易触发 `EINVAL`（CVE-2024-27980），超时还可能残留僵尸子进程。
- **Token 隐性膨胀**：工具 Schema 太大，还没开始提问就已经吃掉几千上万个上下文 Token。
- **明文密钥泄露风险**：API Key / Token 顺手写进 `env`、`args`、`headers` 或 `url`。

### 方案对比

| 能力 | 手动编辑 JSON/TOML | 重量级 GUI 管理器 | **mcp-clinic** |
| :--- | :---: | :---: | :---: |
| 跨 8 大客户端发现配置与 Skills | ❌ | 部分支持 | ✅ |
| 保留 JSONC 与 Codex TOML 无关配置/注释 | ❌ | 部分支持 | ✅ |
| 真实探测 Stdio（NDJSON / `Content-Length`）与 HTTP/SSE | ❌ | 部分支持 | ✅ |
| Token 膨胀审计与单文件离线 HTML 报告 | ❌ | ❌ | ✅ |
| 明文密钥泄露扫描（强制脱敏展示） | ❌ | ❌ | ✅ |
| 无损 Profile 切换与 `--dry-run` 同步（自动备份） | ❌ | 部分支持 | ✅ |
| 内置 Stdio MCP Server + Agent Skill | ❌ | ❌ | ✅ |
| 零运行时依赖、零遥测、`npx` 即用 | ✅ | ❌ | ✅ |

---

## 快速开始

需要 **Node.js >= 18.0.0**，无需全局安装：

```bash
# 1. 扫描 8 大客户端配置与 Skills，检测跨端漂移
npx mcp-clinic scan

# 2. 真实探测各 Server 健康状态（Stdio NDJSON / Content-Length & HTTP/SSE）
npx mcp-clinic doctor

# 3. 审计 Token 占用与疑似明文密钥，并导出单文件离线 HTML 报告
npx mcp-clinic audit --probe --html report.html
```

或者全局安装：

```bash
npm install -g mcp-clinic
mcp-clinic --help
```

### 在 Glama 在线查看与体验

你也可以在 [Glama 上的 mcp-clinic 主页](https://glama.ai/mcp/servers/jj-hope/mcp-clinic) 浏览全部 5 个工具定义、查看质量评分，或直接使用 MCP Inspector 在线试用：

<a href="https://glama.ai/mcp/servers/jj-hope/mcp-clinic">
  <img width="380" height="200" src="https://glama.ai/mcp/servers/jj-hope/mcp-clinic/badges/card.svg" alt="mcp-clinic MCP server" />
</a>

---

## 支持的 8 个客户端

| 客户端 | ID | 配置格式与默认路径 | Skills 目录扫描 |
| :--- | :--- | :--- | :--- |
| **Claude Desktop** | `claude-desktop` | JSON（`mcpServers`）— OS AppData / Application Support / `~/.config/Claude` | — |
| **Claude Code** | `claude-code` | JSON（`mcpServers`）— `~/.claude.json`、`<cwd>/.mcp.json` | `~/.claude/skills`、`<cwd>/.claude/skills` |
| **Cursor** | `cursor` | JSON/JSONC（`mcpServers`）— `~/.cursor/mcp.json`、`<cwd>/.cursor/mcp.json` | `~/.cursor/skills` |
| **Windsurf** | `windsurf` | JSON（`mcpServers`）— `~/.codeium/windsurf/mcp_config.json` | — |
| **VS Code** | `vscode` | JSON/JSONC（`servers`）— OS User 目录 `mcp.json`、`<cwd>/.vscode/mcp.json` | — |
| **Codex CLI** | `codex` | TOML（`[mcp_servers.<name>]`）— `~/.codex/config.toml` | `~/.codex/skills` |
| **Gemini CLI** | `gemini-cli` | JSON（`mcpServers`）— `~/.gemini/settings.json` | `~/.gemini/skills` |
| **Antigravity** | `antigravity` | JSON（`mcpServers`）— `~/.gemini/config/mcp_config.json` | `~/.gemini/config/skills` |

写入时会自动保留 JSON 中的非 MCP 字段以及 Codex TOML 中的无关配置段和注释。

---

## 三合一使用方式

### 1. CLI 命令行

```bash
# 指定客户端扫描（支持逗号分隔或重复 --client）
mcp-clinic scan --client cursor,vscode
mcp-clinic scan --json

# 健康检查并指定超时时间（毫秒）
mcp-clinic doctor --timeout 8000
mcp-clinic doctor --client claude-code --json

# Token 膨胀与密钥审计
mcp-clinic audit                                # 快速基于配置元数据估算
mcp-clinic audit --probe --html mcp-report.html # 实时探测 tools/list + 单文件离线 HTML 报告

# 安全 Profile 切换（停用的 Server 会保存在 ~/.mcp-clinic/disabled-pool.json）
mcp-clinic profile save full --desc "日常全量配置"
mcp-clinic profile list
mcp-clinic profile diff minimal
mcp-clinic profile use minimal --dry-run
mcp-clinic profile use minimal

# 跨客户端同步（自动转换格式，如 Cursor -> VS Code 或 Codex TOML）
mcp-clinic sync --from cursor --to vscode --dry-run
mcp-clinic sync --from cursor --to codex --servers github,filesystem --skills
```

支持 `--no-color` 或环境变量 `NO_COLOR=1` 关闭 ANSI 彩色输出。

### 2. Stdio MCP Server（`mcp-clinic serve`）

把 `mcp-clinic` 接进 AI 客户端，让 Agent 自己做健康体检。`mcp-clinic serve` 同时支持 **NDJSON** 与 **`Content-Length:`** 两种 JSON-RPC 2.0 帧格式（自动匹配客户端格式）。

```json
{
  "mcpServers": {
    "mcp-clinic": {
      "command": "npx",
      "args": ["-y", "mcp-clinic", "serve"]
    }
  }
}
```

> 在 Windows + Node 24+ 环境下，建议使用 `"command": "npx.cmd"`（或 `"command": "cmd", "args": ["/c", "npx", "-y", "mcp-clinic", "serve"]`）。

暴露的 5 个 MCP 工具：

| 工具名 | 说明 | 主要参数 |
| :--- | :--- | :--- |
| `scan_agents` | 扫描客户端、Server、Skills 与配置漂移 | `clients?` |
| `doctor_mcp` | 探测 Server 连通性与诊断问题 | `clients?`, `timeoutMs?` |
| `audit_tokens` | 审计 Token 预算与脱敏密钥告警 | `clients?`, `probe?`, `timeoutMs?` |
| `list_profiles` | 列出已保存的 Profile | — |
| `switch_profile` | 预览或切换当前 Profile | `name`, `clients?`, `dryRun?`（*默认 `true`*） |

### 3. Agent Skill（`skills/mcp-clinic/SKILL.md`）

将 `skills/mcp-clinic` 复制到客户端的 Skills 目录（例如 `~/.claude/skills/`、`~/.cursor/skills/`、`~/.codex/skills/` 或 `~/.gemini/config/skills/`），即可让 Agent 按安全规范调用扫描、诊断、审计报告和 `--dry-run` 变更预览。

---

## 审计口径说明

- **Token 估算口径**：采用公开说明的 `cl100k` 启发式近似算法（拉丁字符 ~4 字符/token，CJK ~1.5 字符/token，叠加 JSON 标点）。传入 `--probe` 时基于真实 `tools/list` Schema 计算（`live-probe`）；不传 `--probe` 时仅基于配置元数据估算（`config-estimate`）。
- **预算分级**：`healthy`（`< 2,000`）、`moderate`（`2,000–5,999`）、`heavy`（`6,000–11,999`）、`bloated`（`>= 12,000`）。
- **密钥检测规则**：检查 `env`、`args`、`headers`、`url` 中的常见前缀与特征（`ghp_`、`gho_`、`github_pat_`、`sk-ant-`、`sk-`、`xoxb-`/`xoxp-`、`AKIA...`、`AIza...`、`Bearer ...`）以及敏感环境变量名（`TOKEN`、`SECRET`、`API_KEY`、`PASSWORD`、`PRIVATE_KEY`）。会自动忽略 `${VAR}`、`$VAR`、`<YOUR_...>` 等占位符。

---

## 安全与隐私承诺

- **100% 本地运行、零遥测**：不收集使用数据，除你主动发起的 HTTP/SSE Server 探测外不发任何外部网络请求。
- **零运行时依赖**：仅使用 Node.js 内置标准库。
- **默认安全预览**：`profile use` 与 `sync` 支持 `--dry-run`（零写入）；MCP 工具 `switch_profile` 默认 `dryRun: true`。
- **自动备份**：修改任何客户端配置前，都会在 `~/.mcp-clinic/backups/<YYYYMMDD-HHmmss>/` 下创建带时间戳的备份。
- **无损 Profile 切换**：被停用的 Server 定义保存在 `~/.mcp-clinic/disabled-pool.json` 中，切回原 Profile 可完整恢复。
- **密钥强制脱敏**：终端、JSON 输出与 HTML 报告中绝不显示原始密钥明文（例如展示为 `ghp_****0099`）。
- **纯离线 HTML 报告**：无任何外部 CDN、字体或脚本依赖，所有插值文本均做 HTML 转义以防 XSS。

---

## 本地开发

```bash
git clone https://github.com/jj-hope/mcp-clinic.git
cd mcp-clinic
npm install
npm run typecheck
npm run build
npm test
npm pack --dry-run
```

参与贡献请见 [CONTRIBUTING.md](CONTRIBUTING.md)，版本记录请见 [CHANGELOG.md](CHANGELOG.md)。

## 开源协议

[MIT](LICENSE) © 2026 jj-hope
