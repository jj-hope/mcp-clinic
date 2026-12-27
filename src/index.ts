/**
 * mcp-clinic 公共库入口
 * 导出全部类型定义、客户端适配器、核心诊断/审计/配置管理引擎与 Stdio MCP Server
 */

export type {
  AuditReport,
  ClientDiscovery,
  ClientId,
  DiagnosticIssue,
  DiscoveryOptions,
  DoctorReport,
  DuplicateServerGroup,
  IssueSeverity,
  McpToolInfo,
  NormalizedMcpServer,
  NormalizedSkill,
  ProbeResult,
  ProfileActionResult,
  ProfileDefinition,
  ScanReport,
  SecretFinding,
  ServerTokenAudit,
  SyncOptions,
  SyncResult,
  ToolTokenAudit,
  TransportType,
} from "./types.js";

export {
  CLIENT_DISPLAY_NAMES,
  CLIENT_IDS,
  discoverAllClients,
  discoverClient,
  getClientConfigSpec,
  getPrimaryConfigPath,
  writeClientServers,
} from "./adapters/index.js";
export type { ClientConfigSpec } from "./adapters/index.js";

export { runScan } from "./core/scan.js";
export { probeServer, runDoctor } from "./core/probe.js";
export {
  ESTIMATION_METHOD,
  auditSecrets,
  estimateTextTokens,
  runAudit,
} from "./core/audit.js";
export { renderAuditHtmlReport } from "./core/report-html.js";
export {
  diffProfile,
  listProfiles,
  saveProfile,
  useProfile,
} from "./core/profile.js";
export type { ProfileOptions } from "./core/profile.js";
export { runSync } from "./core/sync.js";

export { startMcpServer } from "./mcp-server.js";
export type { StartMcpServerOptions } from "./mcp-server.js";
