import path from "node:path";
import { discoverAllClients, getPrimaryConfigPath, writeClientServers } from "../adapters/index.js";
import type {
  ClientId,
  DiscoveryOptions,
  NormalizedMcpServer,
  ProfileActionResult,
  ProfileDefinition,
} from "../types.js";
import { backupFile, fileExists, getStateDir, readJsonLoose, writeFileAtomic } from "../utils/fs.js";

export interface ProfileOptions extends DiscoveryOptions {
  stateDir?: string;
  dryRun?: boolean;
  backupDir?: string;
}

interface ProfilesStore {
  version: 1;
  profiles: Record<string, ProfileDefinition>;
}

interface DisabledPoolStore {
  version: 1;
  pool: Record<string, NormalizedMcpServer>;
}

function getProfilesPath(stateDir: string): string {
  return path.join(stateDir, "profiles.json");
}

function getPoolPath(stateDir: string): string {
  return path.join(stateDir, "disabled-pool.json");
}

function poolKey(clientId: ClientId, serverName: string): string {
  return `${clientId}::${serverName}`;
}

/**
 * 读取 profiles.json（不存在时返回空结构）
 */
function loadProfilesStore(stateDir: string): ProfilesStore {
  const filePath = getProfilesPath(stateDir);
  if (!fileExists(filePath)) {
    return { version: 1, profiles: {} };
  }
  const parsed = readJsonLoose(filePath) as Partial<ProfilesStore> | null;
  if (parsed && typeof parsed === "object" && parsed.profiles && typeof parsed.profiles === "object") {
    return { version: 1, profiles: parsed.profiles };
  }
  return { version: 1, profiles: {} };
}

/**
 * 写入 profiles.json
 */
function saveProfilesStore(stateDir: string, store: ProfilesStore): void {
  writeFileAtomic(getProfilesPath(stateDir), `${JSON.stringify(store, null, 2)}\n`);
}

/**
 * 读取 disabled-pool.json（保存被停用的完整服务器定义，便于无损恢复）
 */
function loadPoolStore(stateDir: string): DisabledPoolStore {
  const filePath = getPoolPath(stateDir);
  if (!fileExists(filePath)) {
    return { version: 1, pool: {} };
  }
  const parsed = readJsonLoose(filePath) as Partial<DisabledPoolStore> | null;
  if (parsed && typeof parsed === "object" && parsed.pool && typeof parsed.pool === "object") {
    return { version: 1, pool: parsed.pool };
  }
  return { version: 1, pool: {} };
}

/**
 * 写入 disabled-pool.json
 */
function savePoolStore(stateDir: string, store: DisabledPoolStore): void {
  writeFileAtomic(getPoolPath(stateDir), `${JSON.stringify(store, null, 2)}\n`);
}

/**
 * 解析当前生效的客户端过滤选项
 */
function resolveTargetClients(
  profile: ProfileDefinition,
  options?: ProfileOptions
): ClientId[] | undefined {
  if (options?.clients && options.clients.length > 0) {
    return options.clients;
  }
  if (profile.clientFilter && profile.clientFilter.length > 0) {
    return profile.clientFilter;
  }
  return undefined;
}

/**
 * 计算某个 profile 与当前各客户端配置之间的启用/禁用差异
 */
function computeProfilePlan(
  profile: ProfileDefinition,
  pool: DisabledPoolStore,
  options?: ProfileOptions
): Array<{
  clientId: ClientId;
  configPath: string;
  configExists: boolean;
  enabled: string[];
  disabled: string[];
  nextServers: NormalizedMcpServer[];
  toPool: NormalizedMcpServer[];
}> {
  const targetClients = resolveTargetClients(profile, options);
  const discovered = discoverAllClients({
    ...options,
    clients: targetClients,
  });

  const allowedSet = new Set(profile.servers);
  const plan: Array<{
    clientId: ClientId;
    configPath: string;
    configExists: boolean;
    enabled: string[];
    disabled: string[];
    nextServers: NormalizedMcpServer[];
    toPool: NormalizedMcpServer[];
  }> = [];

  for (const client of discovered) {
    const configPath = client.existingConfigPaths[0] ?? getPrimaryConfigPath(client.clientId, options);
    const configExists = fileExists(configPath);

    // 仅处理主配置文件内的条目，避免将项目级配置误写入全局配置文件
    const currentByName = new Map<string, NormalizedMcpServer>();
    for (const server of client.servers) {
      if (server.sourcePath === configPath || client.existingConfigPaths.length <= 1) {
        currentByName.set(server.name, server);
      }
    }

    const enabled: string[] = [];
    const disabled: string[] = [];
    const nextServers: NormalizedMcpServer[] = [];
    const toPool: NormalizedMcpServer[] = [];

    // 处理当前配置中存在的服务器
    for (const server of currentByName.values()) {
      if (allowedSet.has(server.name)) {
        const cleanServer: NormalizedMcpServer = {
          ...server,
          disabled: false,
        };
        nextServers.push(cleanServer);
        if (server.disabled) {
          enabled.push(server.name);
        }
      } else {
        // 移入 disabled-pool 并从当前生效列表移除（确保不支持 disabled 字段的客户端也能真正释放上下文）
        toPool.push({
          ...server,
          disabled: false,
        });
        if (!server.disabled) {
          disabled.push(server.name);
        }
      }
    }

    // 从 disabled-pool 中无损恢复 profile 需要但当前配置缺失的服务器
    for (const serverName of profile.servers) {
      if (currentByName.has(serverName)) {
        continue;
      }
      const pooled = pool.pool[poolKey(client.clientId, serverName)];
      if (pooled) {
        nextServers.push({
          ...pooled,
          clientId: client.clientId,
          sourcePath: configPath,
          disabled: false,
        });
        enabled.push(serverName);
      }
    }

    if (enabled.length > 0 || disabled.length > 0) {
      plan.push({
        clientId: client.clientId,
        configPath,
        configExists,
        enabled: Array.from(new Set(enabled)).sort(),
        disabled: Array.from(new Set(disabled)).sort(),
        nextServers: nextServers.sort((a, b) => a.name.localeCompare(b.name)),
        toPool,
      });
    }
  }

  return plan;
}

/**
 * 保存当前已启用的 MCP 服务器集合为命名 Profile
 */
export async function saveProfile(
  name: string,
  options?: ProfileOptions & {
    description?: string;
    servers?: string[];
    clientFilter?: ClientId[];
  }
): Promise<ProfileActionResult> {
  const trimmedName = name.trim();
  if (!trimmedName) {
    throw new Error("Profile name must not be empty.");
  }

  const stateDir = options?.stateDir ?? getStateDir(options);
  const dryRun = Boolean(options?.dryRun);
  const discovered = discoverAllClients(options);
  const store = loadProfilesStore(stateDir);
  const pool = loadPoolStore(stateDir);

  const serverSet = new Set<string>(options?.servers ?? []);
  if (!options?.servers) {
    for (const client of discovered) {
      for (const server of client.servers) {
        if (!server.disabled) {
          serverSet.add(server.name);
        }
      }
    }
  }

  // 同时快照当前所有已发现服务器定义到 disabled-pool，保证后续切换永不丢失定义
  for (const client of discovered) {
    for (const server of client.servers) {
      pool.pool[poolKey(client.clientId, server.name)] = {
        ...server,
        disabled: false,
      };
    }
  }

  const now = new Date().toISOString();
  const existing = store.profiles[trimmedName];
  const profile: ProfileDefinition = {
    name: trimmedName,
    description: options?.description ?? existing?.description,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
    servers: Array.from(serverSet).sort(),
    clientFilter: options?.clientFilter ?? options?.clients,
  };

  if (!dryRun) {
    store.profiles[trimmedName] = profile;
    saveProfilesStore(stateDir, store);
    savePoolStore(stateDir, pool);
  }

  return {
    action: "save",
    dryRun,
    profileName: trimmedName,
    changes: [],
    profiles: dryRun ? Object.values({ ...store.profiles, [trimmedName]: profile }) : Object.values(store.profiles),
  };
}

/**
 * 列出已保存的全部 Profiles
 */
export async function listProfiles(options?: ProfileOptions): Promise<ProfileActionResult> {
  const stateDir = options?.stateDir ?? getStateDir(options);
  const store = loadProfilesStore(stateDir);
  const profiles = Object.values(store.profiles).sort((a, b) => a.name.localeCompare(b.name));

  return {
    action: "list",
    dryRun: true,
    changes: [],
    profiles,
  };
}

/**
 * 只读对比指定 Profile 与当前各客户端配置之间的差异
 */
export async function diffProfile(
  name: string,
  options?: ProfileOptions
): Promise<ProfileActionResult> {
  const trimmedName = name.trim();
  const stateDir = options?.stateDir ?? getStateDir(options);
  const store = loadProfilesStore(stateDir);
  const profile = store.profiles[trimmedName];
  if (!profile) {
    throw new Error(`Profile "${trimmedName}" not found.`);
  }

  const pool = loadPoolStore(stateDir);
  const plan = computeProfilePlan(profile, pool, options);

  return {
    action: "diff",
    dryRun: true,
    profileName: trimmedName,
    changes: plan.map((item) => ({
      clientId: item.clientId,
      configPath: item.configPath,
      enabled: item.enabled,
      disabled: item.disabled,
    })),
  };
}

/**
 * 切换到指定 Profile（dryRun=true 时严格零写入；正式写入前自动备份并保存被停用定义至 disabled-pool）
 */
export async function useProfile(
  name: string,
  options?: ProfileOptions
): Promise<ProfileActionResult> {
  const trimmedName = name.trim();
  const stateDir = options?.stateDir ?? getStateDir(options);
  const dryRun = Boolean(options?.dryRun);
  const store = loadProfilesStore(stateDir);
  const profile = store.profiles[trimmedName];
  if (!profile) {
    throw new Error(`Profile "${trimmedName}" not found.`);
  }

  const pool = loadPoolStore(stateDir);
  const plan = computeProfilePlan(profile, pool, options);

  const changes: ProfileActionResult["changes"] = [];

  if (dryRun) {
    for (const item of plan) {
      changes.push({
        clientId: item.clientId,
        configPath: item.configPath,
        enabled: item.enabled,
        disabled: item.disabled,
      });
    }
    return {
      action: "use",
      dryRun: true,
      profileName: trimmedName,
      changes,
    };
  }

  // 先持久化即将被移除的服务器定义，防止写入过程中异常导致定义丢失
  let poolDirty = false;
  for (const item of plan) {
    for (const server of item.toPool) {
      pool.pool[poolKey(item.clientId, server.name)] = server;
      poolDirty = true;
    }
  }
  if (poolDirty) {
    savePoolStore(stateDir, pool);
  }

  for (const item of plan) {
    let backupPath: string | undefined;
    if (item.configExists) {
      backupPath = backupFile(item.configPath, options?.backupDir);
    }

    writeClientServers(item.clientId, item.nextServers, {
      ...options,
      targetPath: item.configPath,
    });

    changes.push({
      clientId: item.clientId,
      configPath: item.configPath,
      enabled: item.enabled,
      disabled: item.disabled,
      backupPath,
    });
  }

  return {
    action: "use",
    dryRun: false,
    profileName: trimmedName,
    changes,
  };
}
