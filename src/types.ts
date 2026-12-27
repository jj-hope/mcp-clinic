/**
 * 支持的 AI 客户端标识
 */
export type ClientId =
  | "claude-desktop"
  | "claude-code"
  | "cursor"
  | "windsurf"
  | "vscode"
  | "codex"
  | "gemini-cli"
  | "antigravity";

/**
 * MCP 服务传输协议类型
 */
export type TransportType = "stdio" | "http" | "sse" | "unknown";

/**
 * 归一化后的 MCP 服务配置
 */
export interface NormalizedMcpServer {
  name: string;
  clientId: ClientId;
  sourcePath: string;
  transport: TransportType;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  headers?: Record<string, string>;
  disabled?: boolean;
  raw?: Record<string, unknown>;
}

/**
 * 归一化后的 Agent Skill 条目
 */
export interface NormalizedSkill {
  name: string;
  clientId: ClientId;
  path: string;
  description?: string;
}

/**
 * 单个客户端的本地发现结果
 */
export interface ClientDiscovery {
  clientId: ClientId;
  displayName: string;
  configPaths: string[];
  existingConfigPaths: string[];
  skillsDirs: string[];
  detected: boolean;
  servers: NormalizedMcpServer[];
  skills: NormalizedSkill[];
  parseErrors: Array<{ path: string; message: string }>;
}

/**
 * 发现与路径解析选项
 */
export interface DiscoveryOptions {
  homeDir?: string;
  cwd?: string;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  clients?: ClientId[];
}

/**
 * 跨客户端重复定义的服务分组及漂移信息
 */
export interface DuplicateServerGroup {
  name: string;
  clients: ClientId[];
  drifted: boolean;
  driftReasons: string[];
}

/**
 * scan 命令输出报告
 */
export interface ScanReport {
  timestamp: string;
  platform: NodeJS.Platform;
  clients: ClientDiscovery[];
  totalClientsDetected: number;
  totalServers: number;
  totalSkills: number;
  duplicates: DuplicateServerGroup[];
}

/**
 * MCP 工具定义摘要
 */
export interface McpToolInfo {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
}

/**
 * 诊断问题严重级别
 */
export type IssueSeverity = "error" | "warn" | "info";

/**
 * 单条诊断问题
 */
export interface DiagnosticIssue {
  code: string;
  severity: IssueSeverity;
  message: string;
  fixHint?: string;
}

/**
 * 单个 MCP 服务的探测结果
 */
export interface ProbeResult {
  server: NormalizedMcpServer;
  status: "healthy" | "degraded" | "error" | "skipped";
  latencyMs: number;
  protocolVersion?: string;
  serverInfo?: { name?: string; version?: string };
  tools: McpToolInfo[];
  issues: DiagnosticIssue[];
  error?: string;
}

/**
 * doctor 命令输出报告
 */
export interface DoctorReport {
  timestamp: string;
  results: ProbeResult[];
  summary: {
    total: number;
    healthy: number;
    degraded: number;
    error: number;
    skipped: number;
  };
}

/**
 * 单个工具的 Token 估算结果
 */
export interface ToolTokenAudit {
  name: string;
  descriptionLength: number;
  schemaBytes: number;
  estimatedTokens: number;
}

/**
 * 单个服务的 Token 审计结果
 */
export interface ServerTokenAudit {
  serverName: string;
  clientId: ClientId;
  toolCount: number;
  estimatedTokens: number;
  tokenSource: "live-probe" | "config-estimate";
  tools: ToolTokenAudit[];
}

/**
 * 明文敏感信息扫描发现项（仅保留脱敏预览）
 */
export interface SecretFinding {
  clientId: ClientId;
  serverName: string;
  sourcePath: string;
  location: string;
  ruleId: string;
  severity: "high" | "medium";
  maskedPreview: string;
  recommendation: string;
}

/**
 * audit 命令输出报告
 */
export interface AuditReport {
  timestamp: string;
  budgetLevel: "healthy" | "moderate" | "heavy" | "bloated";
  totalEstimatedTokens: number;
  estimationMethod: string;
  servers: ServerTokenAudit[];
  topHeavyTools: Array<ToolTokenAudit & { serverName: string; clientId: ClientId }>;
  secrets: SecretFinding[];
  doctorSummary?: DoctorReport["summary"];
  probeResults?: ProbeResult[];
  recommendations: string[];
}

/**
 * Profile 配置定义
 */
export interface ProfileDefinition {
  name: string;
  description?: string;
  createdAt: string;
  updatedAt: string;
  servers: string[];
  clientFilter?: ClientId[];
}

/**
 * Profile 操作结果
 */
export interface ProfileActionResult {
  action: "save" | "use" | "list" | "diff";
  dryRun: boolean;
  profileName?: string;
  changes: Array<{
    clientId: ClientId;
    configPath: string;
    enabled: string[];
    disabled: string[];
    backupPath?: string;
  }>;
  profiles?: ProfileDefinition[];
}

/**
 * 跨客户端同步选项
 */
export interface SyncOptions extends DiscoveryOptions {
  from: ClientId;
  to: ClientId;
  servers?: string[];
  includeSkills?: boolean;
  dryRun?: boolean;
  backupDir?: string;
}

/**
 * 跨客户端同步结果
 */
export interface SyncResult {
  from: ClientId;
  to: ClientId;
  dryRun: boolean;
  targetConfigPath: string;
  backupPath?: string;
  serversSynced: string[];
  serversSkipped: string[];
  skillsSynced: string[];
}
