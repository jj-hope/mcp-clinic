import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type {
  ClientDiscovery,
  ClientId,
  DiscoveryOptions,
  NormalizedMcpServer,
  NormalizedSkill,
  TransportType,
} from "../types.js";
import { expandHome, fileExists, readJsonLoose, writeFileAtomic } from "../utils/fs.js";
import { parseCodexMcpServers, updateCodexMcpServers } from "../utils/toml.js";

/**
 * 全部支持的 AI 客户端标识列表
 */
export const CLIENT_IDS: readonly ClientId[] = [
  "claude-desktop",
  "claude-code",
  "cursor",
  "windsurf",
  "vscode",
  "codex",
  "gemini-cli",
  "antigravity",
] as const;

/**
 * 客户端展示名称映射
 */
export const CLIENT_DISPLAY_NAMES: Record<ClientId, string> = {
  "claude-desktop": "Claude Desktop",
  "claude-code": "Claude Code",
  cursor: "Cursor",
  windsurf: "Windsurf",
  vscode: "VS Code",
  codex: "Codex CLI",
  "gemini-cli": "Gemini CLI",
  antigravity: "Antigravity",
};

/**
 * 单个客户端的配置路径与格式规范
 */
export interface ClientConfigSpec {
  clientId: ClientId;
  displayName: string;
  format: "json" | "toml";
  serversKey: "mcpServers" | "servers" | "mcp_servers";
  configPaths: string[];
  primaryConfigPath: string;
  skillsDirs: string[];
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function dedupePaths(paths: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const p of paths) {
    const normalized = p.replace(/\\/g, "/").toLowerCase();
    if (!seen.has(normalized)) {
      seen.add(normalized);
      result.push(p);
    }
  }
  return result;
}

function getPathModule(platform: NodeJS.Platform) {
  return platform === "win32" ? path.win32 : path.posix;
}

function getWinAppData(homeDir: string, options?: DiscoveryOptions): string {
  if (options?.env?.APPDATA) {
    return options.env.APPDATA;
  }
  // 显式指定了 homeDir 但未传入 env 时，不读取宿主真实 APPDATA 以保证测试隔离
  if (!options?.homeDir && process.env.APPDATA) {
    return process.env.APPDATA;
  }
  return path.win32.join(homeDir, "AppData", "Roaming");
}

function getLinuxConfigDir(homeDir: string, options?: DiscoveryOptions): string {
  if (options?.env?.XDG_CONFIG_HOME) {
    return options.env.XDG_CONFIG_HOME;
  }
  if (!options?.homeDir && process.env.XDG_CONFIG_HOME) {
    return process.env.XDG_CONFIG_HOME;
  }
  return path.posix.join(homeDir, ".config");
}

function resolveBaseContext(options?: DiscoveryOptions) {
  const platform: NodeJS.Platform = options?.platform ?? process.platform;
  const p = getPathModule(platform);
  const homeDir = options?.homeDir ? expandHome(options.homeDir) : os.homedir();
  const cwd = options?.cwd ? expandHome(options.cwd, homeDir) : process.cwd();
  return { platform, p, homeDir, cwd };
}

/**
 * 获取指定客户端在当前或目标平台下的配置文件与 Skill 目录规范
 */
export function getClientConfigSpec(
  clientId: ClientId,
  options?: DiscoveryOptions
): ClientConfigSpec {
  const { platform, p, homeDir, cwd } = resolveBaseContext(options);
  const displayName = CLIENT_DISPLAY_NAMES[clientId];

  switch (clientId) {
    case "claude-desktop": {
      let configPath: string;
      if (platform === "win32") {
        configPath = p.join(getWinAppData(homeDir, options), "Claude", "claude_desktop_config.json");
      } else if (platform === "darwin") {
        configPath = p.join(
          homeDir,
          "Library",
          "Application Support",
          "Claude",
          "claude_desktop_config.json"
        );
      } else {
        configPath = p.join(
          getLinuxConfigDir(homeDir, options),
          "Claude",
          "claude_desktop_config.json"
        );
      }
      return {
        clientId,
        displayName,
        format: "json",
        serversKey: "mcpServers",
        configPaths: [configPath],
        primaryConfigPath: configPath,
        skillsDirs: [],
      };
    }

    case "claude-code": {
      const globalConfig = p.join(homeDir, ".claude.json");
      const projectConfig = p.join(cwd, ".mcp.json");
      const configPaths = dedupePaths([globalConfig, projectConfig]);
      const skillsDirs = dedupePaths([
        p.join(homeDir, ".claude", "skills"),
        p.join(cwd, ".claude", "skills"),
      ]);
      return {
        clientId,
        displayName,
        format: "json",
        serversKey: "mcpServers",
        configPaths,
        primaryConfigPath: globalConfig,
        skillsDirs,
      };
    }

    case "cursor": {
      const globalConfig = p.join(homeDir, ".cursor", "mcp.json");
      const projectConfig = p.join(cwd, ".cursor", "mcp.json");
      const configPaths = dedupePaths([globalConfig, projectConfig]);
      return {
        clientId,
        displayName,
        format: "json",
        serversKey: "mcpServers",
        configPaths,
        primaryConfigPath: globalConfig,
        skillsDirs: [p.join(homeDir, ".cursor", "skills")],
      };
    }

    case "windsurf": {
      const globalConfig = p.join(homeDir, ".codeium", "windsurf", "mcp_config.json");
      return {
        clientId,
        displayName,
        format: "json",
        serversKey: "mcpServers",
        configPaths: [globalConfig],
        primaryConfigPath: globalConfig,
        skillsDirs: [],
      };
    }

    case "vscode": {
      let globalConfig: string;
      if (platform === "win32") {
        globalConfig = p.join(getWinAppData(homeDir, options), "Code", "User", "mcp.json");
      } else if (platform === "darwin") {
        globalConfig = p.join(
          homeDir,
          "Library",
          "Application Support",
          "Code",
          "User",
          "mcp.json"
        );
      } else {
        globalConfig = p.join(getLinuxConfigDir(homeDir, options), "Code", "User", "mcp.json");
      }
      const projectConfig = p.join(cwd, ".vscode", "mcp.json");
      return {
        clientId,
        displayName,
        format: "json",
        serversKey: "servers",
        configPaths: dedupePaths([globalConfig, projectConfig]),
        primaryConfigPath: globalConfig,
        skillsDirs: [],
      };
    }

    case "codex": {
      const globalConfig = p.join(homeDir, ".codex", "config.toml");
      return {
        clientId,
        displayName,
        format: "toml",
        serversKey: "mcp_servers",
        configPaths: [globalConfig],
        primaryConfigPath: globalConfig,
        skillsDirs: [p.join(homeDir, ".codex", "skills")],
      };
    }

    case "gemini-cli": {
      const globalConfig = p.join(homeDir, ".gemini", "settings.json");
      return {
        clientId,
        displayName,
        format: "json",
        serversKey: "mcpServers",
        configPaths: [globalConfig],
        primaryConfigPath: globalConfig,
        skillsDirs: [p.join(homeDir, ".gemini", "skills")],
      };
    }

    case "antigravity": {
      const globalConfig = p.join(homeDir, ".gemini", "config", "mcp_config.json");
      return {
        clientId,
        displayName,
        format: "json",
        serversKey: "mcpServers",
        configPaths: [globalConfig],
        primaryConfigPath: globalConfig,
        skillsDirs: [p.join(homeDir, ".gemini", "config", "skills")],
      };
    }
  }
}

/**
 * 获取客户端主配置文件路径（用于写入或同步目标）
 */
export function getPrimaryConfigPath(clientId: ClientId, options?: DiscoveryOptions): string {
  return getClientConfigSpec(clientId, options).primaryConfigPath;
}

function toStringRecord(value: unknown): Record<string, string> | undefined {
  if (!isPlainObject(value)) return undefined;
  const out: Record<string, string> = {};
  let hasAny = false;
  for (const [k, v] of Object.entries(value)) {
    if (v === undefined || v === null) continue;
    out[k] = typeof v === "string" ? v : String(v);
    hasAny = true;
  }
  return hasAny ? out : undefined;
}

function toStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.map((item) => (typeof item === "string" ? item : String(item)));
}

function inferTransport(
  raw: Record<string, unknown>,
  command: string | undefined,
  url: string | undefined
): TransportType {
  const declared = typeof raw.type === "string" ? raw.type : typeof raw.transport === "string" ? raw.transport : undefined;
  if (declared) {
    const lower = declared.toLowerCase();
    if (lower === "sse") return "sse";
    if (lower === "http" || lower === "streamable-http" || lower === "streamablehttp") {
      return "http";
    }
    if (lower === "stdio") return "stdio";
  }

  if (url) {
    try {
      const parsed = new URL(url);
      if (parsed.pathname.toLowerCase().endsWith("/sse") || parsed.pathname.toLowerCase().includes("/sse/")) {
        return "sse";
      }
    } catch {
      if (/\/sse(\?|$)/i.test(url)) {
        return "sse";
      }
    }
    return "http";
  }

  if (command) {
    return "stdio";
  }

  return "unknown";
}

function normalizeServerEntry(
  name: string,
  clientId: ClientId,
  sourcePath: string,
  raw: Record<string, unknown>
): NormalizedMcpServer {
  const command = typeof raw.command === "string" ? raw.command : undefined;
  const args = toStringArray(raw.args);
  const env = toStringRecord(raw.env);
  const url =
    typeof raw.url === "string"
      ? raw.url
      : typeof raw.serverUrl === "string"
        ? raw.serverUrl
        : typeof raw.httpUrl === "string"
          ? raw.httpUrl
          : undefined;
  const headers = toStringRecord(raw.headers ?? raw.http_headers);

  let disabled: boolean | undefined;
  if (raw.disabled === true || raw.enabled === false) {
    disabled = true;
  } else if (raw.disabled === false || raw.enabled === true) {
    disabled = false;
  }

  const transport = inferTransport(raw, command, url);

  return {
    name,
    clientId,
    sourcePath,
    transport,
    ...(command !== undefined ? { command } : {}),
    ...(args !== undefined ? { args } : {}),
    ...(env !== undefined ? { env } : {}),
    ...(url !== undefined ? { url } : {}),
    ...(headers !== undefined ? { headers } : {}),
    ...(disabled !== undefined ? { disabled } : {}),
    raw,
  };
}

/**
 * 解析 SKILL.md 顶部的 YAML frontmatter，提取 `name` 与 `description`
 */
function parseSkillFrontmatter(content: string): { name?: string; description?: string } {
  const normalized = content.charCodeAt(0) === 0xfeff ? content.slice(1) : content;
  const match = normalized.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!match) return {};
  const yaml = match[1];
  const lines = yaml.split(/\r?\n/);

  let name: string | undefined;
  let description: string | undefined;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const nameMatch = line.match(/^name:\s*(.+)$/);
    if (nameMatch) {
      name = unquoteYamlValue(nameMatch[1].trim());
      continue;
    }
    const descMatch = line.match(/^description:\s*(.*)$/);
    if (descMatch) {
      const value = descMatch[1].trim();
      if (value === "|" || value === ">") {
        const folded: string[] = [];
        while (i + 1 < lines.length && /^[ \t]+/.test(lines[i + 1])) {
          i += 1;
          folded.push(lines[i].trim());
        }
        description = folded.join(" ").trim();
      } else {
        description = unquoteYamlValue(value);
      }
    }
  }

  return { name, description };
}

function unquoteYamlValue(value: string): string {
  if (
    (value.startsWith("\"") && value.endsWith("\"")) ||
    (value.startsWith("'") && value.endsWith("'"))
  ) {
    return value.slice(1, -1);
  }
  return value;
}

function discoverSkillsInDir(clientId: ClientId, skillsDir: string): NormalizedSkill[] {
  if (!fileExists(skillsDir)) return [];
  const skills: NormalizedSkill[] = [];
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(skillsDir, { withFileTypes: true });
  } catch {
    return [];
  }

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    if (entry.name.startsWith(".")) continue;
    const skillFolder = path.join(skillsDir, entry.name);
    let skillFile = path.join(skillFolder, "SKILL.md");
    if (!fileExists(skillFile)) {
      const lowerCandidate = path.join(skillFolder, "skill.md");
      if (!fileExists(lowerCandidate)) {
        continue;
      }
      skillFile = lowerCandidate;
    }

    let description: string | undefined;
    let skillName = entry.name;
    try {
      const text = fs.readFileSync(skillFile, "utf8");
      const meta = parseSkillFrontmatter(text);
      if (meta.name) skillName = meta.name;
      if (meta.description) description = meta.description;
    } catch {
      // 忽略单个 SKILL.md 读取失败
    }

    skills.push({
      name: skillName,
      clientId,
      path: skillFolder,
      ...(description !== undefined ? { description } : {}),
    });
  }

  return skills;
}

/**
 * 发现单个客户端的本地配置、MCP 服务与 Skills
 */
export function discoverClient(
  clientId: ClientId,
  options?: DiscoveryOptions
): ClientDiscovery {
  const spec = getClientConfigSpec(clientId, options);
  const existingConfigPaths: string[] = [];
  const servers: NormalizedMcpServer[] = [];
  const skills: NormalizedSkill[] = [];
  const parseErrors: Array<{ path: string; message: string }> = [];

  for (const configPath of spec.configPaths) {
    if (!fileExists(configPath)) continue;
    existingConfigPaths.push(configPath);

    try {
      if (spec.format === "toml") {
        const rawText = fs.readFileSync(configPath, "utf8");
        const serverMap = parseCodexMcpServers(rawText);
        for (const [name, entry] of Object.entries(serverMap)) {
          servers.push(normalizeServerEntry(name, clientId, configPath, entry));
        }
      } else {
        const parsed = readJsonLoose<unknown>(configPath);
        if (!isPlainObject(parsed)) {
          parseErrors.push({ path: configPath, message: "Config root must be a JSON object" });
          continue;
        }
        const serverMap = parsed[spec.serversKey];
        if (serverMap === undefined) {
          continue;
        }
        if (!isPlainObject(serverMap)) {
          parseErrors.push({
            path: configPath,
            message: `Expected "${spec.serversKey}" to be an object`,
          });
          continue;
        }
        for (const [name, entry] of Object.entries(serverMap)) {
          if (isPlainObject(entry)) {
            servers.push(normalizeServerEntry(name, clientId, configPath, entry));
          }
        }
      }
    } catch (err) {
      parseErrors.push({
        path: configPath,
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }

  let hasExistingSkillsDir = false;
  for (const skillsDir of spec.skillsDirs) {
    if (fileExists(skillsDir)) {
      hasExistingSkillsDir = true;
      skills.push(...discoverSkillsInDir(clientId, skillsDir));
    }
  }

  const detected = existingConfigPaths.length > 0 || hasExistingSkillsDir;

  return {
    clientId,
    displayName: spec.displayName,
    configPaths: spec.configPaths,
    existingConfigPaths,
    skillsDirs: spec.skillsDirs,
    detected,
    servers,
    skills,
    parseErrors,
  };
}

/**
 * 发现全部（或指定）客户端的本地配置、MCP 服务与 Skills
 */
export function discoverAllClients(options?: DiscoveryOptions): ClientDiscovery[] {
  const targetClients: readonly ClientId[] =
    options?.clients && options.clients.length > 0 ? options.clients : CLIENT_IDS;
  return targetClients.map((clientId) => discoverClient(clientId, options));
}

function serializeServerForJsonClient(
  clientId: ClientId,
  server: NormalizedMcpServer
): Record<string, unknown> {
  // 从 raw 起步以尽量保留客户端特有的扩展字段
  const entry: Record<string, unknown> = server.raw ? { ...server.raw } : {};

  // 清理 TOML 特有字段避免跨客户端同步污染 JSON 配置
  if (clientId !== "codex" && server.clientId === "codex") {
    delete entry.bearer_token_env_var;
    delete entry.http_headers;
    delete entry.enabled;
  }

  if (server.command !== undefined) {
    entry.command = server.command;
  } else {
    delete entry.command;
  }

  if (server.args !== undefined) {
    entry.args = [...server.args];
  } else {
    delete entry.args;
  }

  if (server.env !== undefined && Object.keys(server.env).length > 0) {
    entry.env = { ...server.env };
  } else {
    delete entry.env;
  }

  if (server.url !== undefined) {
    entry.url = server.url;
  } else {
    delete entry.url;
    delete entry.serverUrl;
    delete entry.httpUrl;
  }

  if (server.headers !== undefined && Object.keys(server.headers).length > 0) {
    entry.headers = { ...server.headers };
  } else {
    delete entry.headers;
  }

  // VS Code mcp.json 规范通常显式标注 type
  if (clientId === "vscode" && server.transport !== "unknown") {
    entry.type = server.transport;
  }

  if (server.disabled === true) {
    entry.disabled = true;
    delete entry.enabled;
  } else if (server.disabled === false) {
    delete entry.disabled;
    delete entry.enabled;
  }

  return entry;
}

function serializeServerForCodex(server: NormalizedMcpServer): Record<string, unknown> {
  const entry: Record<string, unknown> = server.raw ? { ...server.raw } : {};

  // 移除 JSON 客户端特有字段
  delete entry.disabled;
  delete entry.type;
  delete entry.transport;
  delete entry.serverUrl;
  delete entry.httpUrl;
  delete entry.headers;

  if (server.command !== undefined) {
    entry.command = server.command;
  } else {
    delete entry.command;
  }

  if (server.args !== undefined) {
    entry.args = [...server.args];
  } else {
    delete entry.args;
  }

  if (server.env !== undefined && Object.keys(server.env).length > 0) {
    entry.env = { ...server.env };
  } else {
    delete entry.env;
  }

  if (server.url !== undefined) {
    entry.url = server.url;
  } else {
    delete entry.url;
  }

  if (server.headers !== undefined && Object.keys(server.headers).length > 0) {
    entry.http_headers = { ...server.headers };
  } else {
    delete entry.http_headers;
  }

  if (server.disabled === true) {
    entry.enabled = false;
  } else if (server.disabled === false && entry.enabled === false) {
    delete entry.enabled;
  }

  return entry;
}

/**
 * 将归一化后的 MCP 服务列表写回目标客户端配置文件。
 * 会完整保留 JSON 中的非 MCP 顶层字段及 TOML 中的非 `mcp_servers` 配置段。
 * 返回实际写入的文件路径。
 */
export function writeClientServers(
  clientId: ClientId,
  servers: NormalizedMcpServer[],
  options?: DiscoveryOptions & { targetPath?: string }
): string {
  const spec = getClientConfigSpec(clientId, options);
  const targetPath = options?.targetPath
    ? expandHome(options.targetPath, options.homeDir)
    : spec.primaryConfigPath;

  if (spec.format === "toml") {
    const existing = fileExists(targetPath) ? fs.readFileSync(targetPath, "utf8") : "";
    const serverMap: Record<string, Record<string, unknown>> = {};
    for (const server of servers) {
      serverMap[server.name] = serializeServerForCodex(server);
    }
    const nextContent = updateCodexMcpServers(existing, serverMap);
    writeFileAtomic(targetPath, nextContent);
    return targetPath;
  }

  let root: Record<string, unknown> = {};
  if (fileExists(targetPath)) {
    const parsed = readJsonLoose<unknown>(targetPath);
    if (!isPlainObject(parsed)) {
      throw new Error(`Cannot update non-object JSON config: ${targetPath}`);
    }
    root = parsed;
  }

  const serverMap: Record<string, Record<string, unknown>> = {};
  for (const server of servers) {
    serverMap[server.name] = serializeServerForJsonClient(clientId, server);
  }

  root[spec.serversKey] = serverMap;
  writeFileAtomic(targetPath, JSON.stringify(root, null, 2) + "\n");
  return targetPath;
}
