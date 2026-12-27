<div align="center">

# mcp-clinic

**One zero-dependency checkup for every MCP server across 8 AI coding clients.**

Scan drifted configs, probe real health, audit context token bloat & leaked secrets, switch profiles safely, and sync across clients — **100% local, zero telemetry, zero runtime dependencies.**

[![CI](https://github.com/jj-hope/mcp-clinic/actions/workflows/ci.yml/badge.svg)](https://github.com/jj-hope/mcp-clinic/actions/workflows/ci.yml)
[![Node.js >= 18](https://img.shields.io/badge/node-%3E%3D18.0.0-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Zero Runtime Deps](https://img.shields.io/badge/runtime%20deps-0-success)](package.json)
[![MCP Native](https://img.shields.io/badge/MCP-native-6f42c1)](https://modelcontextprotocol.io/)
[![jj-hope/mcp-clinic MCP server](https://glama.ai/mcp/servers/jj-hope/mcp-clinic/badges/score.svg)](https://glama.ai/mcp/servers/jj-hope/mcp-clinic)

**English** | [简体中文](README_CN.md)

</div>

[![Indexed on TensorBlock MCP Index](https://mcp-index.tensorblock.co/v1/servers/github-jj-hope-mcp-clinic-0d1718c3/badge.svg)](https://www.tensorblock.co/mcp/servers/github-jj-hope-mcp-clinic-0d1718c3)

<p align="center">
  <img src="docs/assets/terminal-preview.png" alt="mcp-clinic CLI terminal preview showing scan and audit output" width="100%" />
</p>

<p align="center">
  <img src="docs/assets/report-preview.png" alt="mcp-clinic single-file offline HTML audit report preview" width="100%" />
</p>

---

## Why mcp-clinic?

Using more than one AI client turns local MCP configuration into a mess:

- **Scattered formats**: JSONC comments in some clients, VS Code uses `"servers"` instead of `"mcpServers"`, and Codex CLI uses `config.toml`.
- **Silent config drift**: The same server ends up with different commands, args, or URLs across editors.
- **Windows spawn traps**: Bare `npx` commands fail with `EINVAL` on Node 24+ (CVE-2024-27980) or leave zombie child processes behind.
- **Hidden context bloat**: Oversized tool schemas silently consume thousands of tokens before your first prompt.
- **Plaintext secrets**: API keys and tokens get pasted directly into `env`, `args`, `headers`, or `url`.

### How it compares

| Capability | Manual JSON/TOML Editing | Heavy GUI Managers | **mcp-clinic** |
| :--- | :---: | :---: | :---: |
| Cross-client discovery (8 clients + skills) | ❌ | Partial | ✅ |
| JSONC & Codex TOML round-trip preservation | ❌ | Partial | ✅ |
| Live Stdio (NDJSON / `Content-Length`) & HTTP/SSE probe | ❌ | Partial | ✅ |
| Context token bloat audit & offline HTML report | ❌ | ❌ | ✅ |
| Masked secret leak scanner | ❌ | ❌ | ✅ |
| Non-destructive profiles & `--dry-run` sync with backups | ❌ | Partial | ✅ |
| Built-in MCP server + Agent Skill | ❌ | ❌ | ✅ |
| Zero runtime deps, zero telemetry, instant `npx` | ✅ | ❌ | ✅ |

---

## Quick Start

Requires **Node.js >= 18.0.0**. No global install needed:

```bash
# 1. Discover configs & skills across 8 clients and detect drift
npx mcp-clinic scan

# 2. Probe live server health (Stdio NDJSON / Content-Length & HTTP/SSE)
npx mcp-clinic doctor

# 3. Audit context token usage & leaked secrets + export offline HTML report
npx mcp-clinic audit --probe --html report.html
```

Or install globally:

```bash
npm install -g mcp-clinic
mcp-clinic --help
```

### Try on Glama

You can also browse `mcp-clinic`'s 5 tools, inspect its quality score, or test it online in your browser using [MCP Inspector on Glama](https://glama.ai/mcp/servers/jj-hope/mcp-clinic):

<a href="https://glama.ai/mcp/servers/jj-hope/mcp-clinic">
  <img width="380" height="200" src="https://glama.ai/mcp/servers/jj-hope/mcp-clinic/badges/card.svg" alt="mcp-clinic MCP server" />
</a>

---

## Supported Clients (8)

| Client | ID | Config Format & Default Paths | Skills Discovery |
| :--- | :--- | :--- | :--- |
| **Claude Desktop** | `claude-desktop` | JSON (`mcpServers`) — OS AppData / Application Support / `~/.config/Claude` | — |
| **Claude Code** | `claude-code` | JSON (`mcpServers`) — `~/.claude.json`, `<cwd>/.mcp.json` | `~/.claude/skills`, `<cwd>/.claude/skills` |
| **Cursor** | `cursor` | JSON/JSONC (`mcpServers`) — `~/.cursor/mcp.json`, `<cwd>/.cursor/mcp.json` | `~/.cursor/skills` |
| **Windsurf** | `windsurf` | JSON (`mcpServers`) — `~/.codeium/windsurf/mcp_config.json` | — |
| **VS Code** | `vscode` | JSON/JSONC (`servers`) — OS User dir `mcp.json`, `<cwd>/.vscode/mcp.json` | — |
| **Codex CLI** | `codex` | TOML (`[mcp_servers.<name>]`) — `~/.codex/config.toml` | `~/.codex/skills` |
| **Gemini CLI** | `gemini-cli` | JSON (`mcpServers`) — `~/.gemini/settings.json` | `~/.gemini/skills` |
| **Antigravity** | `antigravity` | JSON (`mcpServers`) — `~/.gemini/config/mcp_config.json` | `~/.gemini/config/skills` |

Non-MCP JSON keys and unrelated TOML sections/comments are preserved when writing configs back.

---

## 3-in-1 Usage

### 1. CLI

```bash
# Scan specific clients (comma-separated or repeated --client)
mcp-clinic scan --client cursor,vscode
mcp-clinic scan --json

# Health diagnostics with custom timeout (ms)
mcp-clinic doctor --timeout 8000
mcp-clinic doctor --client claude-code --json

# Token bloat & secret audit
mcp-clinic audit                                # Fast config-based estimate
mcp-clinic audit --probe --html mcp-report.html # Live tools/list + single-file HTML report

# Safe profile switching (disabled servers are preserved in ~/.mcp-clinic/disabled-pool.json)
mcp-clinic profile save full --desc "All daily servers"
mcp-clinic profile list
mcp-clinic profile diff minimal
mcp-clinic profile use minimal --dry-run
mcp-clinic profile use minimal

# Cross-client sync (auto-converts formats, e.g. Cursor -> VS Code or Codex TOML)
mcp-clinic sync --from cursor --to vscode --dry-run
mcp-clinic sync --from cursor --to codex --servers github,filesystem --skills
```

Pass `--no-color` (or set `NO_COLOR=1`) to disable ANSI styling.

### 2. Stdio MCP Server (`mcp-clinic serve`)

Let your AI assistant diagnose your MCP environment directly. `mcp-clinic serve` speaks both **NDJSON** and **`Content-Length:`** JSON-RPC 2.0 framing (auto-matched to the client).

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

> On Windows with Node 24+, prefer `"command": "npx.cmd"` (or `"command": "cmd", "args": ["/c", "npx", "-y", "mcp-clinic", "serve"]`).

Exposed MCP tools (5):

| Tool | Purpose | Key Parameters |
| :--- | :--- | :--- |
| `scan_agents` | Scan clients, servers, skills & cross-client drift | `clients?` |
| `doctor_mcp` | Probe server connectivity & diagnostics | `clients?`, `timeoutMs?` |
| `audit_tokens` | Audit token budget & masked secret findings | `clients?`, `probe?`, `timeoutMs?` |
| `list_profiles` | List saved server profiles | — |
| `switch_profile` | Preview or switch active profile | `name`, `clients?`, `dryRun?` *(defaults to `true`)* |

### 3. Agent Skill (`skills/mcp-clinic/SKILL.md`)

Copy `skills/mcp-clinic` into your client's skills directory (for example `~/.claude/skills/`, `~/.cursor/skills/`, `~/.codex/skills/`, or `~/.gemini/config/skills/`). The skill guides coding agents to inspect health, generate reports, and always preview mutations with `--dry-run` first.

---

## Understanding Audit Results

- **Token estimation method**: Documented heuristic `cl100k`-approx (`latin~4ch/tok`, `cjk~1.5ch/tok`, JSON punctuation). With `--probe`, tool schemas come from live `tools/list` responses (`live-probe`). Without `--probe`, counts come from config metadata (`config-estimate`).
- **Budget levels**: `healthy` (`< 2,000`), `moderate` (`2,000–5,999`), `heavy` (`6,000–11,999`), `bloated` (`>= 12,000`).
- **Secret detection**: Scans `env`, `args`, `headers`, and `url` for common patterns (`ghp_`, `gho_`, `github_pat_`, `sk-ant-`, `sk-`, `xoxb-`/`xoxp-`, `AKIA...`, `AIza...`, `Bearer ...`) and sensitive env key names (`TOKEN`, `SECRET`, `API_KEY`, `PASSWORD`, `PRIVATE_KEY`). Placeholder references like `${VAR}`, `$VAR`, and `<YOUR_...>` are ignored.

---

## Safety & Privacy Guarantees

- **100% local & zero telemetry**: No analytics, no outbound requests except explicit HTTP/SSE server probes you invoke.
- **Zero runtime dependencies**: Built strictly on Node.js standard library modules.
- **Dry-run first**: `profile use` and `sync` support `--dry-run` with zero file writes; MCP tool `switch_profile` defaults to `dryRun: true`.
- **Automatic backups**: Modifying any client config creates a timestamped backup under `~/.mcp-clinic/backups/<YYYYMMDD-HHmmss>/`.
- **Non-destructive profiles**: Disabled server definitions are stored in `~/.mcp-clinic/disabled-pool.json` so switching back restores them completely.
- **Always-masked secrets**: Raw secret values are never printed to the terminal, JSON output, or HTML report (e.g., `ghp_****0099`).
- **Offline HTML reports**: Zero external CDNs, fonts, or scripts; all interpolated text is HTML-escaped against XSS.

---

## Development

```bash
git clone https://github.com/jj-hope/mcp-clinic.git
cd mcp-clinic
npm install
npm run typecheck
npm run build
npm test
npm pack --dry-run
```

See [CONTRIBUTING.md](CONTRIBUTING.md) for guidelines and [CHANGELOG.md](CHANGELOG.md) for release notes.

## License

[MIT](LICENSE) © 2026 jj-hope
