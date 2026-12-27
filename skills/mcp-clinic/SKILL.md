---
name: mcp-clinic
description: Diagnose, audit, profile, and sync MCP servers across AI coding agents (Claude Desktop, Claude Code, Cursor, Windsurf, VS Code, Codex CLI, Gemini CLI, Antigravity) using the zero-dependency mcp-clinic CLI or its stdio MCP server. Use when the user asks to inspect MCP configs, fix broken MCP servers, check MCP token bloat or leaked secrets, switch MCP profiles, or sync servers/skills between agents.
---

# mcp-clinic Skill

Use `mcp-clinic` to inspect, diagnose, audit, and manage MCP server configurations across 8 AI coding clients safely and locally.

## Supported Client IDs

`claude-desktop`, `claude-code`, `cursor`, `windsurf`, `vscode`, `codex`, `gemini-cli`, `antigravity`

## Safety Rules (Always Follow)

1. **Dry-run first for mutations**: Before running `profile use` or `sync`, ALWAYS preview with `--dry-run` and confirm changes with the user.
2. **Never expose secrets**: Do not echo raw API keys or tokens from user configs. Rely on `mcp-clinic audit`, which automatically masks secret previews.
3. **Distinguish estimate vs live probe**:
   - `audit` without `--probe` reports `config-estimate` (metadata-only estimate, no live tool list).
   - `audit --probe` spawns/queries servers for exact live `tools/list` schema counts (`live-probe`).
4. **Do not probe untrusted or GUI-launching servers blindly**: Prefer scoping with `--client <id>` or informing the user before `--probe`.
5. **Backups are automatic**: Real writes in `profile use` and `sync` create timestamped backups under `~/.mcp-clinic/backups/`.

## Option A: CLI Workflow (`npx mcp-clinic`)

Use `--json` when you need structured output for programmatic reasoning.

```bash
# 1. Discover all clients, servers, skills, and config drift
npx mcp-clinic scan --json
npx mcp-clinic scan --client cursor,vscode --json

# 2. Probe MCP servers (stdio + HTTP/SSE) and diagnose failures
npx mcp-clinic doctor --client cursor --timeout 10000 --json

# 3. Audit token overhead & scan for hardcoded secrets (masked)
npx mcp-clinic audit --json
npx mcp-clinic audit --probe --html mcp-audit-report.html --json

# 4. Save, inspect, diff, and safely switch MCP profiles
npx mcp-clinic profile save minimal --desc "Core dev servers" --client cursor
npx mcp-clinic profile list --json
npx mcp-clinic profile diff minimal --client cursor --json
npx mcp-clinic profile use minimal --client cursor --dry-run --json
# Only after user confirms:
npx mcp-clinic profile use minimal --client cursor

# 5. Sync servers (and optional skills) across clients
npx mcp-clinic sync --from cursor --to vscode --servers github,filesystem --dry-run --json
npx mcp-clinic sync --from claude-code --to codex --skills --dry-run --json
```

## Option B: MCP Server Mode (`mcp-clinic serve`)

Add to any MCP client config to let agents invoke diagnostics directly over stdio JSON-RPC 2.0:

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

Available MCP tools:
- `scan_agents` — optional `{ clients?: string[] }`. Discovers configs, skills, and drift.
- `doctor_mcp` — optional `{ clients?: string[], timeoutMs?: number }`. Probes servers and reports health & fix hints.
- `audit_tokens` — optional `{ clients?: string[], probe?: boolean, timeoutMs?: number }`. Estimates token budget and flags masked secrets.
- `list_profiles` — lists saved profiles.
- `switch_profile` — `{ name: string, clients?: string[], dryRun?: boolean }`. Defaults to `dryRun: true` for safety; set `dryRun: false` only after explicit user confirmation.

## Troubleshooting Hints

- On Windows, bare `npx` commands inside JSON configs can fail under Node 24 (`EINVAL`). `mcp-clinic doctor` flags these with `WIN_BARE_NPX` and recommends `npx.cmd` or `cmd /c npx`.
- VS Code stores MCP entries under `"servers"` rather than `"mcpServers"`, and Codex CLI uses TOML `[mcp_servers.<name>]`. `mcp-clinic sync` handles format conversion automatically.
- If a config contains JSONC comments or trailing commas, `mcp-clinic` parses them safely without corrupting URLs like `https://`.
