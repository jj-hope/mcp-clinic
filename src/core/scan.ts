import { discoverAllClients } from "../adapters/index.js";
import type {
  ClientId,
  DiscoveryOptions,
  DuplicateServerGroup,
  NormalizedMcpServer,
  ScanReport,
} from "../types.js";

/**
 * 规范化参数数组，便于稳定比较是否发生配置漂移
 */
function normalizeArgs(args?: string[]): string {
  return JSON.stringify(args ?? []);
}

/**
 * 规范化 URL，去除末尾空白后比较
 */
function normalizeUrl(url?: string): string {
  return (url ?? "").trim();
}

/**
 * 比较同一服务器名称在不同客户端下的配置，返回漂移原因列表
 */
function detectDrift(entries: NormalizedMcpServer[]): string[] {
  if (entries.length < 2) {
    return [];
  }

  const reasons: string[] = [];

  const transports = new Set(entries.map((entry) => entry.transport));
  if (transports.size > 1) {
    reasons.push(`transport differs (${Array.from(transports).sort().join(" vs ")})`);
  }

  const commands = new Set(entries.map((entry) => (entry.command ?? "").trim()));
  if (commands.size > 1) {
    const display = Array.from(commands)
      .sort()
      .map((item) => item || "<empty>")
      .join(" vs ");
    reasons.push(`command differs (${display})`);
  }

  const argsSet = new Set(entries.map((entry) => normalizeArgs(entry.args)));
  if (argsSet.size > 1) {
    reasons.push("args differ");
  }

  const urls = new Set(entries.map((entry) => normalizeUrl(entry.url)));
  if (urls.size > 1) {
    const display = Array.from(urls)
      .sort()
      .map((item) => item || "<empty>")
      .join(" vs ");
    reasons.push(`url differs (${display})`);
  }

  return reasons;
}

/**
 * 扫描全部（或指定）AI 客户端的 MCP 服务器与 Skill，并检测跨客户端重复与配置漂移
 */
export async function runScan(options?: DiscoveryOptions): Promise<ScanReport> {
  const clients = discoverAllClients(options);
  const allServers: NormalizedMcpServer[] = [];
  let totalClientsDetected = 0;
  let totalSkills = 0;

  for (const client of clients) {
    if (client.detected) {
      totalClientsDetected += 1;
    }
    totalSkills += client.skills.length;
    allServers.push(...client.servers);
  }

  // 按服务器名称分组，检测跨客户端重复定义
  const grouped = new Map<string, NormalizedMcpServer[]>();
  for (const server of allServers) {
    const list = grouped.get(server.name);
    if (list) {
      list.push(server);
    } else {
      grouped.set(server.name, [server]);
    }
  }

  const duplicates: DuplicateServerGroup[] = [];
  for (const [name, entries] of grouped.entries()) {
    const uniqueClients = Array.from(new Set(entries.map((item) => item.clientId))).sort() as ClientId[];
    if (uniqueClients.length > 1) {
      const driftReasons = detectDrift(entries);
      duplicates.push({
        name,
        clients: uniqueClients,
        drifted: driftReasons.length > 0,
        driftReasons,
      });
    }
  }

  duplicates.sort((a, b) => a.name.localeCompare(b.name));

  return {
    timestamp: new Date().toISOString(),
    platform: options?.platform ?? process.platform,
    clients,
    totalClientsDetected,
    totalServers: allServers.length,
    totalSkills,
    duplicates,
  };
}
