# Contributing to mcp-clinic

Thank you for helping make local MCP configurations cleaner, healthier, and safer across AI coding clients.

## Principles

- **Zero runtime dependencies**: `mcp-clinic` uses only Node.js built-ins (`>= 18.0.0`). Do not add entries under `dependencies` in `package.json`.
- **100% local & privacy-first**: Never send telemetry, upload configs, or print unmasked secrets in logs, reports, or tests.
- **Safe by default**: Any operation that modifies client configs should support `--dry-run` and create an automatic backup before writing.
- **Cross-platform parity**: Account for Windows, macOS, and Linux config paths and process-spawning quirks (e.g., `.cmd`/`.bat`/bare `npx` handling on Windows).
- **Minimal, clean changes**: Keep modules focused and match existing TypeScript (`NodeNext`, strict mode) conventions.

## Development Setup

```bash
git clone https://github.com/jj-hope/mcp-clinic.git
cd mcp-clinic
npm install
npm run typecheck
npm run build
npm test
```

## Project Layout

```text
src/
  types.ts             # Shared TypeScript contracts
  index.ts             # Public library exports
  cli.ts               # CLI entry point (mcp-clinic)
  mcp-server.ts        # Stdio JSON-RPC 2.0 MCP server (mcp-clinic serve)
  adapters/            # Per-client config & skill discovery/writers
  core/                # scan, probe, audit, report-html, profile, sync
  utils/               # fs/JSONC, TOML, ANSI formatting helpers
skills/
  mcp-clinic/SKILL.md  # Agent skill instructions
tests/                 # Vitest suite using temporary directories & mock servers
```

## Adding a Client Adapter

1. Add the client ID to `ClientId` in `src/types.ts`.
2. Add its OS-specific config paths, server map key (`mcpServers`, `servers`, or TOML `[mcp_servers.<name>]`), and skill directories in `src/adapters/clients.ts`.
3. Cover discovery, round-trip read/write, and preservation of unrelated keys/sections in `tests/adapters.test.ts`.
4. Update the client support matrix in `README.md` and `README_CN.md`.

## Testing & Verification

Before opening a pull request, run:

```bash
npm run typecheck
npm run build
npm test
npm pack --dry-run
```

Always use temporary directories (`fs.mkdtempSync`) and fake placeholder secrets in tests—never commit real user paths, personal emails, or real credentials.

## Reporting Bugs

Please include:
- OS and Node.js version (`node -v`)
- `mcp-clinic --version`
- The command executed (with sensitive paths, tokens, and env values redacted)
- Expected vs. actual output

## Pull Requests

1. Fork the repository and create a feature branch.
2. Keep each PR focused on a single fix or feature.
3. Ensure CI passes on Linux, Windows, and macOS (Node 20 & 22).
4. Describe the change clearly and mention any user-visible behavior updates.
