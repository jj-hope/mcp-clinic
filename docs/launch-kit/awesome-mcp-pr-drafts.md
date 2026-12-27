# Awesome-MCP PR Drafts

> **Draft only.** Review each target repository's `CONTRIBUTING.md`, category sorting rules, and current formatting conventions before submitting. Never auto-submit PRs.

---

## 1. `punkpeye/awesome-mcp-servers`

- **PR Title**: `Add mcp-clinic — zero-dependency MCP diagnostics, token/secret audit, profile switcher & sync`
- **Suggested Section**: `CLI Tools` / `Developer Tools` / `Monitoring` (match repo's existing category heading)
- **Entry Line**:
  ```markdown
  - [jj-hope/mcp-clinic](https://github.com/jj-hope/mcp-clinic) 📇 🏠 🪟 🍎 🐧 - Zero-dependency CLI, Stdio MCP server, and Agent Skill to scan, health-check, audit context token bloat & leaked secrets, switch profiles safely, and sync MCP configs across 8 AI clients (Claude Desktop, Claude Code, Cursor, Windsurf, VS Code, Codex CLI, Gemini CLI, Antigravity).
  ```
- **PR Body**:
  ```markdown
  ### Summary
  Adds **mcp-clinic**, an MIT-licensed, zero-runtime-dependency TypeScript tool for managing and auditing local MCP configurations across 8 AI coding clients.

  ### Key Features
  - **Scan & drift detection** across Claude Desktop, Claude Code, Cursor, Windsurf, VS Code (`servers` key), Codex CLI (`config.toml`), Gemini CLI, and Antigravity
  - **Doctor health checks** over Stdio (NDJSON & `Content-Length`) and HTTP/SSE, with Windows `.cmd`/bare `npx` handling and clean child-process cleanup
  - **Token bloat & secret leak audit** with single-file offline HTML report (`--html`) and always-masked secret previews
  - **Safe profile switching & cross-client sync** with `--dry-run`, disabled-server preservation, and automatic backups
  - **3-in-1 interface**: CLI, Stdio MCP server (`mcp-clinic serve`), and Agent Skill (`skills/mcp-clinic/SKILL.md`)

  ### Checklist
  - [x] MIT licensed & open source
  - [x] 100% local, zero telemetry, zero runtime dependencies
  - [x] Alphabetical placement and formatting checked against repo guidelines
  ```

---

## 2. `appcypher/awesome-mcp-servers`

- **PR Title**: `Add mcp-clinic`
- **Suggested Section**: `Developer Tools` or `Utilities`
- **Entry Line**:
  ```markdown
  - [mcp-clinic](https://github.com/jj-hope/mcp-clinic) - Zero-dependency CLI, MCP server, and Agent Skill to scan, probe, audit token bloat & secrets, switch profiles, and sync MCP configs across 8 AI clients.
  ```
- **PR Body**:
  ```markdown
  Adds [mcp-clinic](https://github.com/jj-hope/mcp-clinic), an open-source (MIT), zero-dependency local tool for diagnosing, auditing, and syncing MCP configurations across Claude Desktop, Claude Code, Cursor, Windsurf, VS Code, Codex CLI, Gemini CLI, and Antigravity.

  Includes an interactive offline HTML audit report, masked secret detection, safe `--dry-run` profile switching with backups, and a built-in Stdio MCP server (`mcp-clinic serve`).
  ```

---

## 3. `wong2/awesome-mcp-servers`

- **PR Title**: `Add mcp-clinic (MCP diagnostics, audit & sync CLI/server)`
- **Suggested Section**: `Tools` / `Client Management`
- **Entry Line**:
  ```markdown
  - [mcp-clinic](https://github.com/jj-hope/mcp-clinic) - Local-first, zero-dependency CLI + MCP server + Agent Skill for health-checking MCP servers, auditing context token usage and leaked secrets (with offline HTML report), switching profiles, and syncing configs across 8 AI clients.
  ```
- **PR Body**:
  ```markdown
  ### What is mcp-clinic?
  A lightweight, zero-runtime-dependency Node.js (>=18) tool that runs 100% locally to help developers keep MCP configurations healthy and clean across 8 clients (Claude Desktop, Claude Code, Cursor, Windsurf, VS Code, Codex CLI, Gemini CLI, and Antigravity).

  Highlights:
  - Cross-client scan & config drift detection (JSONC + Codex TOML)
  - Stdio (NDJSON / `Content-Length`) and HTTP/SSE health checks
  - Token bloat audit + masked secret scanner + single-file offline HTML report
  - Non-destructive profile switching & client sync (`--dry-run` + automatic backups)
  - Built-in Stdio MCP server (`mcp-clinic serve`) and Agent Skill
  ```
