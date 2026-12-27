#!/usr/bin/env node
/**
 * mcp-clinic 命令行入口（零运行时依赖）
 * 提供 scan / doctor / audit / profile / sync / serve 全部子命令
 */

import { readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { CLIENT_DISPLAY_NAMES, CLIENT_IDS } from "./adapters/index.js";
import { runAudit } from "./core/audit.js";
import { runDoctor } from "./core/probe.js";
import { diffProfile, listProfiles, saveProfile, useProfile } from "./core/profile.js";
import { renderAuditHtmlReport } from "./core/report-html.js";
import { runScan } from "./core/scan.js";
import { runSync } from "./core/sync.js";
import { startMcpServer } from "./mcp-server.js";
import type {
  AuditReport,
  ClientId,
  DiscoveryOptions,
  DoctorReport,
  ProfileActionResult,
  ScanReport,
  SyncResult,
} from "./types.js";
import {
  createStyler,
  formatBadge,
  renderBar,
  renderTable,
  type Styler,
} from "./utils/ansi.js";

const VALID_CLIENTS = new Set<string>(CLIENT_IDS);

function readPackageVersion(): string {
  const fallback = "0.1.0";
  try {
    const dir = path.dirname(fileURLToPath(import.meta.url));
    const candidates = [
      path.resolve(dir, "../package.json"),
      path.resolve(dir, "../../package.json"),
    ];
    for (const candidate of candidates) {
      try {
        const raw = readFileSync(candidate, "utf8");
        const parsed = JSON.parse(raw) as { name?: string; version?: string };
        if (parsed.version) return parsed.version;
      } catch {
        // 继续尝试下一个候选路径
      }
    }
  } catch {
    // 忽略异常，返回默认版本号
  }
  return fallback;
}

const VERSION = readPackageVersion();

interface ParsedArgs {
  positionals: string[];
  flags: Map<string, string[]>;
  booleans: Set<string>;
}

const VALUE_FLAGS = new Set([
  "client",
  "clients",
  "timeout",
  "html",
  "desc",
  "description",
  "from",
  "to",
  "servers",
  "home",
  "state-dir",
]);

const BOOLEAN_FLAGS = new Set([
  "json",
  "no-color",
  "probe",
  "dry-run",
  "skills",
  "help",
  "h",
  "version",
  "v",
  "fail-on-error",
  "strict",
]);

/** 解析 CLI 参数，支持 --flag value、--flag=value 与重复参数 */
function parseArgs(argv: string[]): ParsedArgs {
  const positionals: string[] = [];
  const flags = new Map<string, string[]>();
  const booleans = new Set<string>();

  const pushFlag = (name: string, value: string): void => {
    const existing = flags.get(name);
    if (existing) {
      existing.push(value);
    } else {
      flags.set(name, [value]);
    }
  };

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === "--") {
      positionals.push(...argv.slice(i + 1));
      break;
    }

    if (token.startsWith("--")) {
      const eqIdx = token.indexOf("=");
      const rawName = eqIdx === -1 ? token.slice(2) : token.slice(2, eqIdx);
      const inlineValue = eqIdx === -1 ? undefined : token.slice(eqIdx + 1);

      if (BOOLEAN_FLAGS.has(rawName) && inlineValue === undefined) {
        booleans.add(rawName);
        continue;
      }

      if (VALUE_FLAGS.has(rawName)) {
        if (inlineValue !== undefined) {
          pushFlag(rawName, inlineValue);
        } else if (i + 1 < argv.length) {
          i += 1;
          pushFlag(rawName, argv[i]);
        } else {
          throw new Error(`Missing value for flag --${rawName}`);
        }
        continue;
      }

      throw new Error(`Unknown flag: --${rawName}`);
    }

    if (token === "-h") {
      booleans.add("help");
      continue;
    }
    if (token === "-v") {
      booleans.add("version");
      continue;
    }
    if (token.startsWith("-") && token.length > 1) {
      throw new Error(`Unknown flag: ${token}`);
    }

    positionals.push(token);
  }

  return { positionals, flags, booleans };
}

function getSingleFlag(parsed: ParsedArgs, ...names: string[]): string | undefined {
  for (const name of names) {
    const vals = parsed.flags.get(name);
    if (vals && vals.length > 0) return vals[vals.length - 1];
  }
  return undefined;
}

function parseListFlag(parsed: ParsedArgs, ...names: string[]): string[] | undefined {
  const items: string[] = [];
  for (const name of names) {
    const vals = parsed.flags.get(name);
    if (!vals) continue;
    for (const v of vals) {
      for (const part of v.split(",")) {
        const trimmed = part.trim();
        if (trimmed.length > 0) items.push(trimmed);
      }
    }
  }
  return items.length > 0 ? items : undefined;
}

function parseClientsFlag(parsed: ParsedArgs): ClientId[] | undefined {
  const rawList = parseListFlag(parsed, "client", "clients");
  if (!rawList) return undefined;
  const unique: ClientId[] = [];
  for (const id of rawList) {
    if (!VALID_CLIENTS.has(id)) {
      throw new Error(
        `Invalid client ID "${id}". Supported: ${CLIENT_IDS.join(", ")}`,
      );
    }
    const typed = id as ClientId;
    if (!unique.includes(typed)) unique.push(typed);
  }
  return unique;
}

function parseRequiredClient(value: string | undefined, flagName: string): ClientId {
  if (!value) {
    throw new Error(`Missing required flag --${flagName} <client>`);
  }
  if (!VALID_CLIENTS.has(value)) {
    throw new Error(
      `Invalid --${flagName} client ID "${value}". Supported: ${CLIENT_IDS.join(", ")}`,
    );
  }
  return value as ClientId;
}

function parseTimeoutFlag(parsed: ParsedArgs): number | undefined {
  const raw = getSingleFlag(parsed, "timeout");
  if (raw === undefined) return undefined;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 100) {
    throw new Error(`Invalid --timeout "${raw}". Expected milliseconds >= 100.`);
  }
  return Math.floor(n);
}

function buildDiscoveryOptions(parsed: ParsedArgs): DiscoveryOptions {
  const opts: DiscoveryOptions = {};
  const clients = parseClientsFlag(parsed);
  const homeDir = getSingleFlag(parsed, "home");
  if (clients) opts.clients = clients;
  if (homeDir) opts.homeDir = path.resolve(homeDir);
  return opts;
}

function printBanner(styler: Styler, subtitle: string): void {
  const title = styler.bold(styler.cyan(`mcp-clinic v${VERSION}`));
  const sep = styler.dim("·");
  process.stdout.write(`\n${title} ${sep} ${styler.dim(subtitle)}\n\n`);
}

function printHelp(styler: Styler): void {
  printBanner(styler, "Diagnose, audit, profile & sync MCP across AI coding agents");
  const text = [
    styler.bold("USAGE"),
    `  mcp-clinic <command> [options]`,
    "",
    styler.bold("COMMANDS"),
    `  scan                          Discover clients, MCP servers, skills & config drift`,
    `  doctor                        Probe MCP servers (stdio + HTTP/SSE) & report health`,
    `  audit                         Audit token footprint & masked secret findings`,
    `  profile save <name>           Save current enabled servers as a named profile`,
    `  profile list                  List saved profiles`,
    `  profile diff <name>           Show changes needed to switch to a profile`,
    `  profile use <name>            Switch clients to a profile (auto-backup enabled)`,
    `  sync --from <c> --to <c>      Sync MCP servers (and optional skills) between clients`,
    `  serve                         Start stdio JSON-RPC 2.0 MCP server`,
    "",
    styler.bold("OPTIONS"),
    `  --client <id[,id...]>         Filter clients (repeatable). Valid: ${CLIENT_IDS.join(", ")}`,
    `  --timeout <ms>                Probe timeout per server in milliseconds`,
    `  --probe                       (audit) Live tools/list probe for exact schema tokens`,
    `  --html <path>                 (audit) Write self-contained single-file HTML report`,
    `  --desc <text>                 (profile save) Optional profile description`,
    `  --servers <a,b>               (sync) Comma-separated allowlist of server names`,
    `  --skills                      (sync) Also copy skill directories containing SKILL.md`,
    `  --dry-run                     Preview changes without modifying any config files`,
    `  --fail-on-error               (doctor) Exit 1 if any server has status "error"`,
    `  --home <dir>                  Override home directory (useful for isolated runs)`,
    `  --state-dir <dir>             Override state directory for profiles & backups`,
    `  --json                        Emit machine-readable JSON to stdout`,
    `  --no-color                    Disable ANSI colors`,
    `  -h, --help                    Show this help message`,
    `  -v, --version                 Show version`,
    "",
    styler.bold("EXAMPLES"),
    `  ${styler.cyan("npx mcp-clinic scan")}`,
    `  ${styler.cyan("npx mcp-clinic doctor --client cursor --timeout 10000")}`,
    `  ${styler.cyan("npx mcp-clinic audit --probe --html report.html")}`,
    `  ${styler.cyan("npx mcp-clinic profile use minimal --dry-run")}`,
    `  ${styler.cyan("npx mcp-clinic sync --from cursor --to vscode --dry-run")}`,
    "",
  ];
  process.stdout.write(`${text.join("\n")}\n`);
}

function renderScanTerminal(report: ScanReport, styler: Styler): void {
  printBanner(styler, `Client & Config Discovery (${report.platform})`);

  const rows = report.clients.map((c) => {
    const status = c.detected ? formatBadge("OK", styler) : styler.dim("not found");
    const serverCount = String(c.servers.length);
    const skillCount = String(c.skills.length);
    const primaryPath =
      c.existingConfigPaths[0] ?? c.configPaths[0] ?? styler.dim("-");
    return [
      `${styler.bold(c.displayName)} ${styler.dim(`(${c.clientId})`)}`,
      status,
      serverCount,
      skillCount,
      styler.dim(primaryPath),
    ];
  });

  process.stdout.write(
    renderTable(["CLIENT", "STATUS", "SERVERS", "SKILLS", "CONFIG"], rows, styler, {
      align: ["left", "left", "right", "right", "left"],
      maxColWidth: 56,
    }) + "\n",
  );

  // 解析错误提示
  const parseErrors = report.clients.flatMap((c) =>
    c.parseErrors.map((e) => ({ clientId: c.clientId, ...e })),
  );
  if (parseErrors.length > 0) {
    process.stdout.write(`\n${styler.bold(styler.yellow("PARSE WARNINGS"))}\n`);
    for (const err of parseErrors) {
      process.stdout.write(
        `  ${formatBadge("WARN", styler)} ${styler.bold(err.clientId)} ${styler.dim(err.path)}: ${err.message}\n`,
      );
    }
  }

  // 跨客户端漂移检测
  if (report.duplicates.length > 0) {
    process.stdout.write(`\n${styler.bold("CROSS-CLIENT DUPLICATES")}\n`);
    const dupRows = report.duplicates.map((d) => [
      styler.bold(d.name),
      d.clients.join(", "),
      d.drifted ? formatBadge("DRIFT", styler) : styler.green("aligned"),
      d.driftReasons.join("; ") || styler.dim("-"),
    ]);
    process.stdout.write(
      renderTable(["SERVER", "CLIENTS", "STATE", "DETAILS"], dupRows, styler, {
        maxColWidth: 48,
      }) + "\n",
    );
  }

  process.stdout.write(
    `\n${styler.dim("Summary:")} ${styler.bold(String(report.totalClientsDetected))} clients detected · ${styler.bold(String(report.totalServers))} servers · ${styler.bold(String(report.totalSkills))} skills · ${styler.bold(String(report.duplicates.filter((d) => d.drifted).length))} drifted\n\n`,
  );
}

function renderDoctorTerminal(report: DoctorReport, styler: Styler): void {
  printBanner(styler, "MCP Connectivity & Health Diagnostics");

  if (report.results.length === 0) {
    process.stdout.write(`${styler.dim("No MCP servers found to probe.")}\n\n`);
    return;
  }

  const rows = report.results.map((r) => [
    styler.bold(r.server.name),
    r.server.clientId,
    r.server.transport,
    formatBadge(r.status, styler),
    r.status === "skipped" ? styler.dim("-") : `${r.latencyMs}ms`,
    String(r.tools.length),
  ]);

  process.stdout.write(
    renderTable(
      ["SERVER", "CLIENT", "TRANSPORT", "STATUS", "LATENCY", "TOOLS"],
      rows,
      styler,
      { align: ["left", "left", "left", "left", "right", "right"] },
    ) + "\n",
  );

  // 打印问题与修复建议
  const withIssues = report.results.filter(
    (r) => r.issues.length > 0 || Boolean(r.error),
  );
  if (withIssues.length > 0) {
    process.stdout.write(`\n${styler.bold("DIAGNOSTIC DETAILS")}\n`);
    for (const r of withIssues) {
      process.stdout.write(
        `\n  ${formatBadge(r.status, styler)} ${styler.bold(r.server.name)} ${styler.dim(`(${r.server.clientId})`)}\n`,
      );
      if (r.error && r.issues.length === 0) {
        process.stdout.write(`    ${styler.red("✖")} ${r.error}\n`);
      }
      for (const issue of r.issues) {
        const icon =
          issue.severity === "error"
            ? styler.red("✖")
            : issue.severity === "warn"
              ? styler.yellow("▲")
              : styler.cyan("ℹ");
        process.stdout.write(
          `    ${icon} ${styler.bold(issue.code)}: ${issue.message}\n`,
        );
        if (issue.fixHint) {
          process.stdout.write(`      ${styler.dim("Hint:")} ${issue.fixHint}\n`);
        }
      }
    }
  }

  const s = report.summary;
  process.stdout.write(
    `\n${styler.dim("Summary:")} ${styler.bold(String(s.total))} total · ${styler.green(`${s.healthy} healthy`)} · ${styler.yellow(`${s.degraded} degraded`)} · ${styler.red(`${s.error} error`)} · ${styler.cyan(`${s.skipped} skipped`)}\n\n`,
  );
}

function renderAuditTerminal(
  report: AuditReport,
  styler: Styler,
  htmlPath?: string,
): void {
  printBanner(styler, "Token Budget & Secret Hygiene Audit");

  const budgetColor =
    report.budgetLevel === "healthy"
      ? styler.green
      : report.budgetLevel === "moderate"
        ? styler.yellow
        : report.budgetLevel === "heavy"
          ? styler.yellow
          : styler.red;

  process.stdout.write(
    `  ${styler.dim("Budget:")} ${formatBadge(report.budgetLevel, styler)}  ${budgetColor(styler.bold(`${report.totalEstimatedTokens.toLocaleString("en-US")} est. tokens`))}  ${styler.dim(`(${report.estimationMethod})`)}\n`,
  );
  if (htmlPath) {
    process.stdout.write(`  ${styler.dim("HTML Report:")} ${styler.cyan(htmlPath)}\n`);
  }

  // 横向 Token 占用条形图
  if (report.servers.length > 0) {
    const sorted = [...report.servers].sort(
      (a, b) => b.estimatedTokens - a.estimatedTokens,
    );
    const maxTokens = Math.max(1, ...sorted.map((s) => s.estimatedTokens));

    process.stdout.write(`\n${styler.bold("SERVER TOKEN FOOTPRINT")}\n`);
    const rows = sorted.map((s) => {
      const ratio = s.estimatedTokens / maxTokens;
      const barColor =
        s.estimatedTokens >= 3000
          ? styler.red
          : s.estimatedTokens >= 1200
            ? styler.yellow
            : styler.green;
      const sourceLabel =
        s.tokenSource === "live-probe"
          ? styler.green("live")
          : styler.dim("estimate");
      return [
        styler.bold(s.serverName),
        s.clientId,
        `${renderBar(ratio, 22, styler, barColor)} ${s.estimatedTokens.toLocaleString("en-US")}`,
        String(s.toolCount),
        sourceLabel,
      ];
    });
    process.stdout.write(
      renderTable(
        ["SERVER", "CLIENT", "TOKENS", "TOOLS", "SOURCE"],
        rows,
        styler,
        { align: ["left", "left", "left", "right", "left"] },
      ) + "\n",
    );
  } else {
    process.stdout.write(`\n${styler.dim("No MCP servers found to audit.")}\n`);
  }

  // 体积最大的工具列表
  if (report.topHeavyTools.length > 0) {
    process.stdout.write(`\n${styler.bold("TOP HEAVY TOOLS")}\n`);
    const toolRows = report.topHeavyTools.slice(0, 8).map((t) => [
      styler.bold(t.name),
      `${t.serverName} ${styler.dim(`(${t.clientId})`)}`,
      `${t.estimatedTokens.toLocaleString("en-US")}`,
      `${t.schemaBytes} B`,
    ]);
    process.stdout.write(
      renderTable(["TOOL", "SERVER", "EST. TOKENS", "SCHEMA"], toolRows, styler, {
        align: ["left", "left", "right", "right"],
        maxColWidth: 42,
      }) + "\n",
    );
  }

  // 脱敏密钥告警表
  if (report.secrets.length > 0) {
    process.stdout.write(
      `\n${styler.bold(styler.red(`SECRET FINDINGS (${report.secrets.length})`))}\n`,
    );
    const secRows = report.secrets.map((sec) => [
      formatBadge(sec.severity, styler),
      `${sec.serverName} ${styler.dim(`(${sec.clientId})`)}`,
      sec.location,
      styler.yellow(sec.maskedPreview),
      sec.recommendation,
    ]);
    process.stdout.write(
      renderTable(
        ["SEVERITY", "SERVER", "LOCATION", "MASKED", "FIX HINT"],
        secRows,
        styler,
        { maxColWidth: 46 },
      ) + "\n",
    );
  } else {
    process.stdout.write(
      `\n${styler.green("✓")} No hardcoded secrets detected in scanned MCP configs.\n`,
    );
  }

  // 建议列表
  if (report.recommendations.length > 0) {
    process.stdout.write(`\n${styler.bold("RECOMMENDATIONS")}\n`);
    for (const rec of report.recommendations) {
      process.stdout.write(`  ${styler.cyan("→")} ${rec}\n`);
    }
  }

  process.stdout.write("\n");
}

function renderProfileTerminal(result: ProfileActionResult, styler: Styler): void {
  printBanner(styler, `Profile: ${result.action}${result.dryRun ? " (dry-run)" : ""}`);

  if (result.action === "list") {
    const profiles = result.profiles ?? [];
    if (profiles.length === 0) {
      process.stdout.write(
        `${styler.dim('No saved profiles yet. Run "mcp-clinic profile save <name>".')}\n\n`,
      );
      return;
    }
    const rows = profiles.map((p) => [
      styler.bold(p.name),
      String(p.servers.length),
      p.servers.slice(0, 5).join(", ") +
        (p.servers.length > 5 ? ` (+${p.servers.length - 5})` : ""),
      p.description ?? styler.dim("-"),
      styler.dim(p.updatedAt.slice(0, 10)),
    ]);
    process.stdout.write(
      renderTable(
        ["PROFILE", "COUNT", "SERVERS", "DESCRIPTION", "UPDATED"],
        rows,
        styler,
        { align: ["left", "right", "left", "left", "left"], maxColWidth: 40 },
      ) + "\n\n",
    );
    return;
  }

  if (result.action === "save") {
    process.stdout.write(
      `${formatBadge("OK", styler)} Saved profile ${styler.bold(result.profileName ?? "")}.\n\n`,
    );
    return;
  }

  if (result.changes.length === 0) {
    process.stdout.write(
      `${styler.green("✓")} Already aligned with profile ${styler.bold(result.profileName ?? "")}. No changes needed.\n\n`,
    );
    return;
  }

  const rows = result.changes.map((c) => [
    styler.bold(c.clientId),
    c.enabled.length > 0 ? styler.green(`+${c.enabled.join(", +")}`) : styler.dim("-"),
    c.disabled.length > 0 ? styler.red(`-${c.disabled.join(", -")}`) : styler.dim("-"),
    c.backupPath ? styler.dim(c.backupPath) : result.dryRun ? styler.cyan("dry-run") : styler.dim("-"),
  ]);
  process.stdout.write(
    renderTable(["CLIENT", "ENABLE", "DISABLE", "BACKUP"], rows, styler, {
      maxColWidth: 44,
    }) + "\n\n",
  );
}

function renderSyncTerminal(result: SyncResult, styler: Styler): void {
  printBanner(
    styler,
    `Sync: ${CLIENT_DISPLAY_NAMES[result.from]} -> ${CLIENT_DISPLAY_NAMES[result.to]}${result.dryRun ? " (dry-run)" : ""}`,
  );
  const badge = result.dryRun ? formatBadge("DRY-RUN", styler) : formatBadge("SYNCED", styler);
  process.stdout.write(`  ${badge} Target: ${styler.dim(result.targetConfigPath)}\n`);
  if (result.backupPath) {
    process.stdout.write(`  ${styler.dim("Backup:")} ${result.backupPath}\n`);
  }
  process.stdout.write(
    `  ${styler.dim("Servers synced:")} ${result.serversSynced.length > 0 ? styler.green(result.serversSynced.join(", ")) : styler.dim("none")}\n`,
  );
  if (result.serversSkipped.length > 0) {
    process.stdout.write(
      `  ${styler.dim("Servers skipped:")} ${styler.yellow(result.serversSkipped.join(", "))}\n`,
    );
  }
  if (result.skillsSynced.length > 0) {
    process.stdout.write(
      `  ${styler.dim("Skills synced:")} ${styler.cyan(result.skillsSynced.join(", "))}\n`,
    );
  }
  process.stdout.write("\n");
}

function writeJson(data: unknown): void {
  process.stdout.write(`${JSON.stringify(data, null, 2)}\n`);
}

async function main(): Promise<number> {
  let parsed: ParsedArgs;
  try {
    parsed = parseArgs(process.argv.slice(2));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    process.stderr.write(`Error: ${message}\nRun "mcp-clinic --help" for usage.\n`);
    return 1;
  }

  const noColor = parsed.booleans.has("no-color");
  const jsonOutput = parsed.booleans.has("json");
  const styler = createStyler({ noColor });

  if (parsed.booleans.has("version")) {
    process.stdout.write(jsonOutput ? `${JSON.stringify({ version: VERSION })}\n` : `${VERSION}\n`);
    return 0;
  }

  const command = parsed.positionals[0];
  if (!command || command === "help" || parsed.booleans.has("help")) {
    printHelp(styler);
    return 0;
  }

  try {
    switch (command) {
      case "scan": {
        const report = await runScan(buildDiscoveryOptions(parsed));
        if (jsonOutput) {
          writeJson(report);
        } else {
          renderScanTerminal(report, styler);
        }
        return 0;
      }

      case "doctor": {
        const timeoutMs = parseTimeoutFlag(parsed);
        const report = await runDoctor({
          ...buildDiscoveryOptions(parsed),
          timeoutMs,
        });
        if (jsonOutput) {
          writeJson(report);
        } else {
          renderDoctorTerminal(report, styler);
        }
        const failOnError =
          parsed.booleans.has("fail-on-error") || parsed.booleans.has("strict");
        return failOnError && report.summary.error > 0 ? 1 : 0;
      }

      case "audit": {
        const discoveryOpts = buildDiscoveryOptions(parsed);
        const timeoutMs = parseTimeoutFlag(parsed);
        const probe = parsed.booleans.has("probe");
        const htmlArg = getSingleFlag(parsed, "html");

        const report = await runAudit({
          ...discoveryOpts,
          probe,
          timeoutMs,
        });

        let writtenHtmlPath: string | undefined;
        if (htmlArg) {
          const scanReport = await runScan(discoveryOpts);
          const html = renderAuditHtmlReport(report, scanReport);
          writtenHtmlPath = path.resolve(htmlArg);
          await writeFile(writtenHtmlPath, html, "utf8");
        }

        if (jsonOutput) {
          writeJson(report);
          if (writtenHtmlPath) {
            process.stderr.write(`HTML report written to ${writtenHtmlPath}\n`);
          }
        } else {
          renderAuditTerminal(report, styler, writtenHtmlPath);
        }
        return 0;
      }

      case "profile": {
        const sub = parsed.positionals[1];
        const stateDir = getSingleFlag(parsed, "state-dir");
        const discoveryOpts = buildDiscoveryOptions(parsed);

        if (!sub || sub === "list") {
          const result = await listProfiles({ ...discoveryOpts, stateDir });
          if (jsonOutput) writeJson(result);
          else renderProfileTerminal(result, styler);
          return 0;
        }

        const profileName = parsed.positionals[2];
        if (!profileName) {
          throw new Error(`Missing profile name for "profile ${sub}".`);
        }

        if (sub === "save") {
          const description = getSingleFlag(parsed, "desc", "description");
          const result = await saveProfile(profileName, {
            ...discoveryOpts,
            stateDir,
            description,
          });
          if (jsonOutput) writeJson(result);
          else renderProfileTerminal(result, styler);
          return 0;
        }

        if (sub === "diff") {
          const result = await diffProfile(profileName, { ...discoveryOpts, stateDir });
          if (jsonOutput) writeJson(result);
          else renderProfileTerminal(result, styler);
          return 0;
        }

        if (sub === "use") {
          const dryRun = parsed.booleans.has("dry-run");
          const result = await useProfile(profileName, {
            ...discoveryOpts,
            stateDir,
            dryRun,
          });
          if (jsonOutput) writeJson(result);
          else renderProfileTerminal(result, styler);
          return 0;
        }

        throw new Error(
          `Unknown profile subcommand "${sub}". Expected: save, list, diff, use.`,
        );
      }

      case "sync": {
        const from = parseRequiredClient(getSingleFlag(parsed, "from"), "from");
        const to = parseRequiredClient(getSingleFlag(parsed, "to"), "to");
        const servers = parseListFlag(parsed, "servers");
        const includeSkills = parsed.booleans.has("skills");
        const dryRun = parsed.booleans.has("dry-run");
        const homeDir = getSingleFlag(parsed, "home");
        const stateDir = getSingleFlag(parsed, "state-dir");

        const result = await runSync({
          from,
          to,
          servers,
          includeSkills,
          dryRun,
          homeDir: homeDir ? path.resolve(homeDir) : undefined,
          backupDir: stateDir ? path.join(path.resolve(stateDir), "backups") : undefined,
        });
        if (jsonOutput) writeJson(result);
        else renderSyncTerminal(result, styler);
        return 0;
      }

      case "serve": {
        const homeDir = getSingleFlag(parsed, "home");
        const stateDir = getSingleFlag(parsed, "state-dir");
        await startMcpServer({
          homeDir: homeDir ? path.resolve(homeDir) : undefined,
          stateDir: stateDir ? path.resolve(stateDir) : undefined,
          version: VERSION,
        });
        return 0;
      }

      default:
        throw new Error(
          `Unknown command "${command}". Run "mcp-clinic --help" for usage.`,
        );
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (jsonOutput) {
      writeJson({ error: message });
    } else {
      process.stderr.write(`${styler.red("Error:")} ${message}\n`);
    }
    return 1;
  }
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((err: unknown) => {
    const message = err instanceof Error ? err.message : String(err);
    process.stderr.write(`Fatal error: ${message}\n`);
    process.exitCode = 1;
  });
