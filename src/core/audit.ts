import { discoverAllClients } from "../adapters/index.js";
import type {
  AuditReport,
  ClientId,
  DiscoveryOptions,
  DoctorReport,
  McpToolInfo,
  NormalizedMcpServer,
  ProbeResult,
  SecretFinding,
  ServerTokenAudit,
  ToolTokenAudit,
} from "../types.js";
import { runDoctor } from "./probe.js";

export const ESTIMATION_METHOD = "heuristic-cl100k-approx (latin~4ch/tok, cjk~1.5ch/tok, json-punct)";

interface TokenRule {
  ruleId: string;
  pattern: RegExp;
  severity: "high" | "medium";
  recommendation: string;
  /** 若正则含捕获组，指定需脱敏展示的捕获组索引 */
  valueGroup?: number;
  /** 可选脱敏前缀（如 Bearer ） */
  prefixLabel?: string;
}

const SECRET_RULES: TokenRule[] = [
  {
    ruleId: "github-token-classic",
    pattern: /\b(gh[po]_[A-Za-z0-9]{20,})\b/g,
    severity: "high",
    recommendation: "Revoke the GitHub token and pass it via an environment variable reference (${GITHUB_TOKEN}).",
    valueGroup: 1,
  },
  {
    ruleId: "github-pat",
    pattern: /\b(github_pat_[A-Za-z0-9_]{20,})\b/g,
    severity: "high",
    recommendation: "Revoke the fine-grained GitHub PAT and move it out of static config files.",
    valueGroup: 1,
  },
  {
    ruleId: "anthropic-api-key",
    pattern: /\b(sk-ant-[A-Za-z0-9_-]{16,})\b/g,
    severity: "high",
    recommendation: "Rotate the Anthropic API key and reference it via ${ANTHROPIC_API_KEY}.",
    valueGroup: 1,
  },
  {
    ruleId: "openai-like-api-key",
    pattern: /\b(sk-(?!ant-)[A-Za-z0-9_-]{20,})\b/g,
    severity: "high",
    recommendation: "Rotate the API key and avoid storing literal sk- secrets in MCP configs.",
    valueGroup: 1,
  },
  {
    ruleId: "slack-token",
    pattern: /\b(xox[bpaors]-[A-Za-z0-9-]{16,})\b/g,
    severity: "high",
    recommendation: "Rotate the Slack token and inject it via runtime environment variables.",
    valueGroup: 1,
  },
  {
    ruleId: "aws-access-key-id",
    pattern: /\b(AKIA[0-9A-Z]{16})\b/g,
    severity: "high",
    recommendation: "Rotate the AWS access key and prefer IAM roles or AWS credential profiles.",
    valueGroup: 1,
  },
  {
    ruleId: "google-api-key",
    pattern: /\b(AIza[0-9A-Za-z_-]{30,})\b/g,
    severity: "high",
    recommendation: "Rotate the Google API key, restrict its scope, and move it to env vars.",
    valueGroup: 1,
  },
  {
    ruleId: "bearer-token",
    pattern: /\bBearer\s+([A-Za-z0-9._~+/-]{16,}=*)/gi,
    severity: "high",
    recommendation: "Replace the hardcoded Bearer token with an environment variable reference.",
    valueGroup: 1,
    prefixLabel: "Bearer ",
  },
];

const SUSPICIOUS_KEY_PATTERN =
  /(TOKEN|SECRET|API[_-]?KEY|PASSWORD|PASSWD|PRIVATE[_-]?KEY|ACCESS[_-]?KEY|AUTH[_-]?KEY|CLIENT[_-]?SECRET)/i;

/**
 * 判断值是否为常见的占位符或环境变量引用，避免误报
 */
function isPlaceholderValue(raw: string): boolean {
  const value = raw.trim();
  if (!value) {
    return true;
  }
  if (/^\$\{[^}]+\}$/.test(value) || /^\$[A-Za-z_][A-Za-z0-9_]*$/.test(value)) {
    return true;
  }
  if (/^%[A-Za-z_][A-Za-z0-9_]*%$/.test(value)) {
    return true;
  }
  if (/^<[^>]+>$/.test(value)) {
    return true;
  }
  if (/^(your[-_ ]|example|placeholder|changeme|change[-_]?me|replace[-_]?me|todo|dummy|test[-_]?token|redacted)/i.test(value)) {
    return true;
  }
  if (/^\*+$/.test(value) || /^x{4,}$/i.test(value)) {
    return true;
  }
  return false;
}

/**
 * 安全脱敏密钥字符串，绝不输出完整明文
 */
function maskSecret(raw: string): string {
  const value = raw.trim();
  if (value.length <= 6) {
    return "****";
  }
  if (value.length <= 10) {
    return `${value.slice(0, 2)}****${value.slice(-2)}`;
  }
  // 对于带显著前缀的密钥最多展示前 4~6 个字符，末尾最多 4 个字符
  const headLen = value.startsWith("sk-ant-") ? 6 : value.startsWith("github_pat_") ? 6 : 4;
  const tailLen = value.length >= 20 ? 4 : 2;
  return `${value.slice(0, headLen)}****${value.slice(-tailLen)}`;
}

/**
 * 使用近似 cl100k 启发式规则估算文本的 Token 数
 * - CJK 字符约 1.5 字符 / token
 * - JSON 结构标点约 0.6 token / 字符
 * - 其余拉丁/数字等约 4 字符 / token
 */
export function estimateTextTokens(text: string): number {
  if (!text) {
    return 0;
  }

  let cjkCount = 0;
  let punctCount = 0;
  let spaceCount = 0;
  let otherCount = 0;

  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    if (
      (code >= 0x4e00 && code <= 0x9fff) ||
      (code >= 0x3400 && code <= 0x4dbf) ||
      (code >= 0x3040 && code <= 0x30ff) ||
      (code >= 0xac00 && code <= 0xd7af)
    ) {
      cjkCount += 1;
    } else if (ch === "{" || ch === "}" || ch === "[" || ch === "]" || ch === ":" || ch === "," || ch === '"' || ch === "'") {
      punctCount += 1;
    } else if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r") {
      spaceCount += 1;
    } else {
      otherCount += 1;
    }
  }

  const estimate = cjkCount / 1.5 + punctCount * 0.6 + spaceCount * 0.25 + otherCount / 4;
  return Math.max(1, Math.ceil(estimate));
}

/**
 * 扫描值中的模式化密钥，若命中则生成脱敏告警
 */
function scanValueForSecrets(
  server: NormalizedMcpServer,
  location: string,
  value: string,
  findings: SecretFinding[],
  seenKeys: Set<string>
): void {
  if (!value || isPlaceholderValue(value)) {
    return;
  }

  for (const rule of SECRET_RULES) {
    rule.pattern.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = rule.pattern.exec(value)) !== null) {
      const secretToken = match[rule.valueGroup ?? 0] ?? match[0];
      if (!secretToken || isPlaceholderValue(secretToken)) {
        continue;
      }
      const dedupeKey = `${server.clientId}::${server.name}::${location}::${rule.ruleId}`;
      if (seenKeys.has(dedupeKey)) {
        continue;
      }
      seenKeys.add(dedupeKey);
      const masked = `${rule.prefixLabel ?? ""}${maskSecret(secretToken)}`;
      findings.push({
        clientId: server.clientId,
        serverName: server.name,
        sourcePath: server.sourcePath,
        location,
        ruleId: rule.ruleId,
        severity: rule.severity,
        maskedPreview: masked,
        recommendation: rule.recommendation,
      });
    }
  }
}

/**
 * 审计 MCP 服务器配置中的明文密钥与凭据泄露风险（输出始终脱敏）
 */
export function auditSecrets(servers: NormalizedMcpServer[]): SecretFinding[] {
  const findings: SecretFinding[] = [];
  const seenKeys = new Set<string>();

  for (const server of servers) {
    // 1. 检查 env 键值
    if (server.env) {
      for (const [key, value] of Object.entries(server.env)) {
        if (typeof value !== "string") {
          continue;
        }
        const location = `env.${key}`;
        const beforeCount = findings.length;
        scanValueForSecrets(server, location, value, findings, seenKeys);

        // 若未命中特定前缀规则，检查可疑环境变量名 + 非占位符字面量
        if (
          findings.length === beforeCount &&
          SUSPICIOUS_KEY_PATTERN.test(key) &&
          value.trim().length >= 8 &&
          !isPlaceholderValue(value)
        ) {
          const dedupeKey = `${server.clientId}::${server.name}::${location}::sensitive-env-literal`;
          if (!seenKeys.has(dedupeKey)) {
            seenKeys.add(dedupeKey);
            findings.push({
              clientId: server.clientId,
              serverName: server.name,
              sourcePath: server.sourcePath,
              location,
              ruleId: "sensitive-env-literal",
              severity: "medium",
              maskedPreview: maskSecret(value),
              recommendation: `Replace literal value in ${location} with an environment variable reference or OS keychain entry.`,
            });
          }
        }
      }
    }

    // 2. 检查 args 数组
    if (server.args) {
      for (let i = 0; i < server.args.length; i += 1) {
        const arg = server.args[i];
        if (typeof arg !== "string") {
          continue;
        }
        scanValueForSecrets(server, `args[${i}]`, arg, findings, seenKeys);
      }
    }

    // 3. 检查 headers
    if (server.headers) {
      for (const [key, value] of Object.entries(server.headers)) {
        if (typeof value !== "string") {
          continue;
        }
        const location = `headers.${key}`;
        const beforeCount = findings.length;
        scanValueForSecrets(server, location, value, findings, seenKeys);

        if (
          findings.length === beforeCount &&
          (SUSPICIOUS_KEY_PATTERN.test(key) || /^authorization$/i.test(key)) &&
          value.trim().length >= 8 &&
          !isPlaceholderValue(value)
        ) {
          const dedupeKey = `${server.clientId}::${server.name}::${location}::sensitive-header-literal`;
          if (!seenKeys.has(dedupeKey)) {
            seenKeys.add(dedupeKey);
            findings.push({
              clientId: server.clientId,
              serverName: server.name,
              sourcePath: server.sourcePath,
              location,
              ruleId: "sensitive-header-literal",
              severity: "medium",
              maskedPreview: maskSecret(value),
              recommendation: `Avoid hardcoding secrets in ${location}; inject via runtime environment variables when supported.`,
            });
          }
        }
      }
    }

    // 4. 检查 url
    if (typeof server.url === "string" && server.url.trim()) {
      scanValueForSecrets(server, "url", server.url, findings, seenKeys);
    }
  }

  // 按严重程度高 -> 低、客户端与服务名排序
  const rank = { high: 0, medium: 1 };
  findings.sort(
    (a, b) =>
      rank[a.severity] - rank[b.severity] ||
      a.clientId.localeCompare(b.clientId) ||
      a.serverName.localeCompare(b.serverName)
  );

  return findings;
}

/**
 * 将单个工具定义转换为 Token 审计明细
 */
function auditTool(tool: McpToolInfo): ToolTokenAudit {
  const description = tool.description ?? "";
  const schemaText = tool.inputSchema ? JSON.stringify(tool.inputSchema) : "{}";
  const schemaBytes = Buffer.byteLength(schemaText, "utf8");
  const fullText = `${tool.name} ${description} ${schemaText}`;
  return {
    name: tool.name,
    descriptionLength: description.length,
    schemaBytes,
    estimatedTokens: estimateTextTokens(fullText),
  };
}

/**
 * 基于配置元数据保守估算 Token（绝不伪造实时工具数量）
 */
function estimateConfigMetadataTokens(server: NormalizedMcpServer): number {
  const summaryPayload = {
    name: server.name,
    transport: server.transport,
    command: server.command,
    args: server.args,
    url: server.url,
    envKeys: server.env ? Object.keys(server.env) : undefined,
    headerKeys: server.headers ? Object.keys(server.headers) : undefined,
  };
  return estimateTextTokens(JSON.stringify(summaryPayload));
}

/**
 * 根据总 Token 数划分预算等级
 */
function classifyBudget(totalTokens: number): AuditReport["budgetLevel"] {
  if (totalTokens < 2000) {
    return "healthy";
  }
  if (totalTokens < 6000) {
    return "moderate";
  }
  if (totalTokens < 12000) {
    return "heavy";
  }
  return "bloated";
}

/**
 * 构建服务器唯一索引键，用于对齐 probe 结果
 */
function serverKey(clientId: ClientId, name: string, sourcePath: string): string {
  return `${clientId}::${name}::${sourcePath}`;
}

/**
 * 执行上下文 Token 占用与凭据安全审计
 */
export async function runAudit(
  options?: DiscoveryOptions & { probe?: boolean; timeoutMs?: number }
): Promise<AuditReport> {
  const clients = discoverAllClients(options);
  const allServers: NormalizedMcpServer[] = [];
  for (const client of clients) {
    allServers.push(...client.servers);
  }

  let doctorReport: DoctorReport | undefined;
  const probeMap = new Map<string, ProbeResult>();
  if (options?.probe) {
    doctorReport = await runDoctor(options);
    for (const res of doctorReport.results) {
      probeMap.set(serverKey(res.server.clientId, res.server.name, res.server.sourcePath), res);
    }
  }

  const serverAudits: ServerTokenAudit[] = [];
  const topHeavyTools: Array<ToolTokenAudit & { serverName: string; clientId: ClientId }> = [];

  for (const server of allServers) {
    const probe = probeMap.get(serverKey(server.clientId, server.name, server.sourcePath));
    // 只有成功拿到实时响应且状态为 healthy/degraded 时才标记 live-probe
    if (probe && (probe.status === "healthy" || probe.status === "degraded") && probe.tools.length > 0) {
      const toolAudits = probe.tools
        .map(auditTool)
        .sort((a, b) => b.estimatedTokens - a.estimatedTokens);
      const estimatedTokens = toolAudits.reduce((sum, item) => sum + item.estimatedTokens, 0);
      serverAudits.push({
        serverName: server.name,
        clientId: server.clientId,
        toolCount: toolAudits.length,
        estimatedTokens,
        tokenSource: "live-probe",
        tools: toolAudits,
      });
      for (const tool of toolAudits) {
        topHeavyTools.push({
          ...tool,
          serverName: server.name,
          clientId: server.clientId,
        });
      }
    } else {
      serverAudits.push({
        serverName: server.name,
        clientId: server.clientId,
        toolCount: 0,
        estimatedTokens: estimateConfigMetadataTokens(server),
        tokenSource: "config-estimate",
        tools: [],
      });
    }
  }

  serverAudits.sort((a, b) => b.estimatedTokens - a.estimatedTokens);
  topHeavyTools.sort((a, b) => b.estimatedTokens - a.estimatedTokens);

  const totalEstimatedTokens = serverAudits.reduce((sum, item) => sum + item.estimatedTokens, 0);
  const budgetLevel = classifyBudget(totalEstimatedTokens);
  const secrets = auditSecrets(allServers);

  const recommendations: string[] = [];
  const liveCount = serverAudits.filter((s) => s.tokenSource === "live-probe").length;
  const estimateCount = serverAudits.length - liveCount;

  if (!options?.probe && allServers.length > 0) {
    recommendations.push(
      "Current audit used config metadata estimation only (no live tool schemas fetched). Run `mcp-clinic audit --probe` for exact per-tool token counts."
    );
  } else if (options?.probe && estimateCount > 0) {
    recommendations.push(
      `${estimateCount} server(s) fell back to config-estimate because live tools/list was unavailable (skipped, auth-required, or errored).`
    );
  }

  if (budgetLevel === "bloated") {
    recommendations.push(
      "Token budget is bloated (>= 12,000 tokens). Use `mcp-clinic profile save` and `profile use` to switch between focused minimal profiles."
    );
  } else if (budgetLevel === "heavy") {
    recommendations.push(
      "Token budget is heavy (6,000–11,999 tokens). Consider disabling infrequently used MCP servers to free context window capacity."
    );
  }

  if (serverAudits.length > 0 && serverAudits[0].estimatedTokens >= 1500) {
    recommendations.push(
      `Heaviest server is "${serverAudits[0].serverName}" (${serverAudits[0].clientId}) at ~${serverAudits[0].estimatedTokens} tokens.`
    );
  }

  if (secrets.length > 0) {
    const highCount = secrets.filter((f) => f.severity === "high").length;
    recommendations.push(
      `Found ${secrets.length} potential plaintext secret(s) (${highCount} high severity). Rotate exposed credentials and reference env vars instead.`
    );
  }

  if (doctorReport && doctorReport.summary.error > 0) {
    recommendations.push(
      `${doctorReport.summary.error} server(s) failed live health checks. Inspect doctor diagnostics and fix broken commands or URLs.`
    );
  }

  return {
    timestamp: new Date().toISOString(),
    budgetLevel,
    totalEstimatedTokens,
    estimationMethod: ESTIMATION_METHOD,
    servers: serverAudits,
    topHeavyTools: topHeavyTools.slice(0, 15),
    secrets,
    doctorSummary: doctorReport?.summary,
    probeResults: doctorReport?.results,
    recommendations,
  };
}
