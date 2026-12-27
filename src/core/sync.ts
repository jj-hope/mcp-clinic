import { cp, mkdir } from "node:fs/promises";
import path from "node:path";
import { discoverClient, getPrimaryConfigPath, writeClientServers } from "../adapters/index.js";
import type { NormalizedMcpServer, SyncOptions, SyncResult } from "../types.js";
import { backupFile, fileExists } from "../utils/fs.js";

/**
 * 将源客户端的 MCP 服务器（及可选 Skills）同步并转换格式到目标客户端
 */
export async function runSync(options: SyncOptions): Promise<SyncResult> {
  if (options.from === options.to) {
    throw new Error(`Source and target client must be different ("${options.from}").`);
  }

  const dryRun = Boolean(options.dryRun);
  const sourceDiscovery = discoverClient(options.from, options);
  const targetDiscovery = discoverClient(options.to, options);

  const targetConfigPath =
    targetDiscovery.existingConfigPaths[0] ?? getPrimaryConfigPath(options.to, options);

  const allowSet =
    options.servers && options.servers.length > 0 ? new Set(options.servers) : undefined;

  // 源客户端按名称去重，优先保留后发现（通常是项目级/主配置）条目
  const sourceByName = new Map<string, NormalizedMcpServer>();
  for (const server of sourceDiscovery.servers) {
    sourceByName.set(server.name, server);
  }

  const targetByName = new Map<string, NormalizedMcpServer>();
  for (const server of targetDiscovery.servers) {
    targetByName.set(server.name, server);
  }

  const serversSynced: string[] = [];
  const serversSkipped: string[] = [];

  for (const [name, server] of sourceByName.entries()) {
    if (allowSet && !allowSet.has(name)) {
      serversSkipped.push(name);
      continue;
    }
    // 保留原 clientId，确保目标 adapter（如 codex -> json）能正确清理源格式特有字段
    targetByName.set(name, {
      ...server,
      sourcePath: targetConfigPath,
    });
    serversSynced.push(name);
  }

  // 若白名单中指定了源客户端不存在的服务器，记录至 skipped
  if (allowSet) {
    for (const requested of allowSet) {
      if (!sourceByName.has(requested) && !serversSkipped.includes(requested)) {
        serversSkipped.push(requested);
      }
    }
  }

  serversSynced.sort();
  serversSkipped.sort();

  let backupPath: string | undefined;
  if (!dryRun && serversSynced.length > 0) {
    if (fileExists(targetConfigPath)) {
      backupPath = backupFile(targetConfigPath, options.backupDir);
    }
    const mergedServers = Array.from(targetByName.values()).sort((a, b) =>
      a.name.localeCompare(b.name)
    );
    writeClientServers(options.to, mergedServers, {
      ...options,
      targetPath: targetConfigPath,
    });
  }

  // 可选同步 Skills（仅复制包含 SKILL.md / skill.md 的目录，保留目标客户端中无关的已有 Skills）
  const skillsSynced: string[] = [];
  if (options.includeSkills && sourceDiscovery.skills.length > 0 && targetDiscovery.skillsDirs.length > 0) {
    const targetSkillsRoot = targetDiscovery.skillsDirs[0];
    const seenFolderNames = new Set<string>();

    for (const skill of sourceDiscovery.skills) {
      const folderName = path.basename(skill.path);
      if (!folderName || seenFolderNames.has(folderName)) {
        continue;
      }
      const hasSkillMd =
        fileExists(path.join(skill.path, "SKILL.md")) ||
        fileExists(path.join(skill.path, "skill.md"));
      if (!hasSkillMd) {
        continue;
      }
      seenFolderNames.add(folderName);
      skillsSynced.push(skill.name);

      if (!dryRun) {
        const destDir = path.join(targetSkillsRoot, folderName);
        await mkdir(targetSkillsRoot, { recursive: true });
        await cp(skill.path, destDir, { recursive: true, force: true });
      }
    }
    skillsSynced.sort();
  }

  return {
    from: options.from,
    to: options.to,
    dryRun,
    targetConfigPath,
    backupPath,
    serversSynced,
    serversSkipped,
    skillsSynced,
  };
}
