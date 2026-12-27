# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.0] - 2026-12-27

Initial open-source release of **mcp-clinic** — a zero-dependency, local-first CLI, Stdio MCP server, and Agent Skill for diagnosing, auditing, switching profiles, and syncing MCP configurations across 8 AI clients.

### Added

- **Cross-client discovery (`mcp-clinic scan`)**:
  - Supports 8 AI clients across Windows, macOS, and Linux: **Claude Desktop**, **Claude Code**, **Cursor**, **Windsurf**, **VS Code**, **Codex CLI**, **Gemini CLI**, and **Antigravity**.
  - Loose JSONC parsing (strips `//` and `/* */` comments safely without corrupting URLs, plus trailing commas).
  - Zero-dependency Codex CLI `config.toml` parser/writer preserving unrelated sections and comments.
  - Detects duplicate server names across clients and flags config drift (`transport`, `command`, `args`, `url`).
  - Discovers local skill directories across supported clients.
- **Health diagnostics (`mcp-clinic doctor`)**:
  - Stdio JSON-RPC 2.0 probing supporting both NDJSON and `Content-Length:` framing (`initialize` -> `notifications/initialized` -> `tools/list`).
  - HTTP/SSE probing with timeout handling and auth-required (`401`/`403`) `degraded` reporting.
  - Windows `cmd.exe /d /s /c` spawn handling for `.cmd`/`.bat`/bare `npx`/`npm`/`pnpm`/`yarn` (avoiding Node 24 `EINVAL` CVE-2024-27980 issues), plus diagnostic warning `WIN_BARE_NPX`.
  - Clean child-process termination on timeout/error/success (including `taskkill /T /F` on Windows).
- **Context token bloat & secret leak audit (`mcp-clinic audit`)**:
  - Heuristic `cl100k`-style token estimation (`latin~4ch/tok`, `cjk~1.5ch/tok`, JSON punctuation) using either live `tools/list` schemas (`--probe`) or config metadata estimates.
  - Budget levels: `healthy` (`< 2,000`), `moderate` (`2,000–5,999`), `heavy` (`6,000–11,999`), `bloated` (`>= 12,000`).
  - Secret scanner across `env`, `args`, `headers`, and `url` (`ghp_`, `gho_`, `github_pat_`, `sk-ant-`, `sk-`, `xoxb-`/`xoxp-`, `AKIA...`, `AIza...`, `Bearer`, sensitive env keys) with placeholder filtering and **always-masked previews**.
  - Single-file, offline, XSS-escaped dark HTML report (`--html <path>`) with KPI cards, search/filters, collapsible server cards, horizontal token bars, tool tables, diagnostics, masked secret alerts, and recommendations.
- **Safe profile switching (`mcp-clinic profile save|list|diff|use`)**:
  - Preserves disabled server definitions in a local disabled pool (`~/.mcp-clinic/disabled-pool.json`) so switching between profiles restores configs without data loss.
  - Strict `--dry-run` preview and automatic timestamped backups before modifying any client config.
- **Cross-client sync (`mcp-clinic sync`)**:
  - Converts server configs between any two supported clients (including VS Code `servers` key and Codex TOML format), with `--servers` allowlist, optional `--skills` copying, `--dry-run`, and automatic backups.
- **Built-in Stdio MCP Server (`mcp-clinic serve`)**:
  - Supports both NDJSON and `Content-Length:` framing and exposes 5 tools: `scan_agents`, `doctor_mcp`, `audit_tokens`, `list_profiles`, and `switch_profile` (defaults to `dryRun: true`).
- **Agent Skill (`skills/mcp-clinic/SKILL.md`)**:
  - Ready-to-use skill instructions for Claude Code, Cursor, Codex CLI, and Antigravity.
- **Packaging & CI**:
  - Zero runtime dependencies (`engines.node >= 18.0.0`), MIT license, GitHub Actions CI matrix (Ubuntu, Windows, macOS × Node 20, 22).
