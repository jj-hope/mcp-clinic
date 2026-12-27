import { spawn, spawnSync } from "node:child_process";
import path from "node:path";
import { discoverAllClients } from "../adapters/index.js";
import type {
  DiagnosticIssue,
  DiscoveryOptions,
  DoctorReport,
  McpToolInfo,
  NormalizedMcpServer,
  ProbeResult,
} from "../types.js";
import { fileExists } from "../utils/fs.js";

const DEFAULT_TIMEOUT_MS = 8000;
const MCP_PROTOCOL_VERSION = "2024-11-05";
const CLIENT_INFO = { name: "mcp-clinic", version: "0.1.0" };
const WIN_BARE_PKG_COMMANDS = new Set(["npx", "npm", "pnpm", "yarn"]);
const MAX_CONCURRENCY = 4;

interface JsonRpcResponse {
  jsonrpc?: string;
  id?: number | string | null;
  result?: Record<string, unknown>;
  error?: { code?: number; message?: string; data?: unknown };
}

interface ProbeOptions {
  timeoutMs?: number;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
}

/**
 * 判断命令字符串是否为不带路径分隔符和扩展名的裸包管理器命令
 */
function isBareWinPkgCommand(command: string): boolean {
  const trimmed = command.trim();
  if (!trimmed || trimmed.includes("/") || trimmed.includes("\\")) {
    return false;
  }
  return WIN_BARE_PKG_COMMANDS.has(trimmed.toLowerCase());
}

/**
 * 判断是否需要通过 cmd.exe 包装启动（规避 Node.js 24 Windows CVE-2024-27980 EINVAL）
 */
function needsWindowsCmdWrapper(command: string, platform: NodeJS.Platform): boolean {
  if (platform !== "win32") {
    return false;
  }
  const lower = command.trim().toLowerCase();
  if (lower.endsWith(".cmd") || lower.endsWith(".bat")) {
    return true;
  }
  return isBareWinPkgCommand(command);
}

/**
 * 为 cmd.exe /d /s /c 构造安全的引号参数片段
 */
function quoteForCmdExe(arg: string): string {
  if (arg === "") {
    return '""';
  }
  // 将内部双引号转义并整体用双引号包裹，避免空格与元字符破坏命令解析
  const escaped = arg.replace(/"/g, '""');
  return `"${escaped}"`;
}

/**
 * 合并环境变量，并在需要时展开对当前进程的 PATH 大小写兼容性
 */
function mergeEnv(baseEnv: NodeJS.ProcessEnv, serverEnv?: Record<string, string>): NodeJS.ProcessEnv {
  const merged: NodeJS.ProcessEnv = { ...baseEnv };
  if (serverEnv) {
    for (const [key, value] of Object.entries(serverEnv)) {
      if (typeof value === "string") {
        merged[key] = value;
      }
    }
  }
  return merged;
}

/**
 * 从环境变量对象中不区分大小写地读取指定键（兼容 Windows Path / PATH）
 */
function getEnvValue(env: NodeJS.ProcessEnv, name: string): string | undefined {
  if (env[name] !== undefined) {
    return env[name];
  }
  const lower = name.toLowerCase();
  for (const [key, value] of Object.entries(env)) {
    if (key.toLowerCase() === lower) {
      return value;
    }
  }
  return undefined;
}

/**
 * 解析命令在文件系统或 PATH 环境变量中的完整路径，不存在时返回 undefined
 */
function resolveExecutablePath(
  command: string,
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv
): string | undefined {
  const trimmed = command.trim();
  if (!trimmed) {
    return undefined;
  }

  // 包含路径分隔符时按具体路径检查
  if (trimmed.includes("/") || trimmed.includes("\\")) {
    if (fileExists(trimmed)) {
      return path.resolve(trimmed);
    }
    if (platform === "win32" && !path.extname(trimmed)) {
      const pathExt = (getEnvValue(env, "PATHEXT") ?? ".COM;.EXE;.BAT;.CMD").split(";");
      for (const ext of pathExt) {
        if (ext && fileExists(`${trimmed}${ext}`)) {
          return path.resolve(`${trimmed}${ext}`);
        }
      }
    }
    return undefined;
  }

  const rawPath = getEnvValue(env, "PATH") ?? "";
  const separator = platform === "win32" ? ";" : ":";
  const dirs = rawPath.split(separator).filter((dir) => dir.length > 0);
  const pathExts =
    platform === "win32" && !path.extname(trimmed)
      ? [...(getEnvValue(env, "PATHEXT") ?? ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean), ""]
      : [""];

  for (const dir of dirs) {
    const cleanDir = dir.replace(/^"+|"+$/g, "");
    for (const ext of pathExts) {
      const candidate = path.join(cleanDir, `${trimmed}${ext}`);
      if (fileExists(candidate)) {
        return candidate;
      }
    }
  }

  return undefined;
}

/**
 * 兼容 NDJSON 和 Content-Length 两种帧格式的 JSON-RPC 流解析器
 */
class JsonRpcStreamParser {
  private buffer = Buffer.alloc(0);
  private readonly onMessage: (msg: JsonRpcResponse, framing: "ndjson" | "content-length") => void;
  private readonly onNoise?: (line: string) => void;

  constructor(
    onMessage: (msg: JsonRpcResponse, framing: "ndjson" | "content-length") => void,
    onNoise?: (line: string) => void
  ) {
    this.onMessage = onMessage;
    this.onNoise = onNoise;
  }

  push(chunk: Buffer): void {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    this.drain();
  }

  private drain(): void {
    while (this.buffer.length > 0) {
      // 跳过前导空白行（仅 CR/LF）
      let start = 0;
      while (start < this.buffer.length && (this.buffer[start] === 0x0d || this.buffer[start] === 0x0a)) {
        start += 1;
      }
      if (start > 0) {
        this.buffer = this.buffer.subarray(start);
        if (this.buffer.length === 0) {
          return;
        }
      }

      // 优先检查是否为 Content-Length 头部
      const headPreview = this.buffer.subarray(0, Math.min(this.buffer.length, 64)).toString("latin1");
      if (/^content-length\s*:/i.test(headPreview)) {
        const headerEndCrlf = this.buffer.indexOf("\r\n\r\n");
        const headerEndLf = this.buffer.indexOf("\n\n");
        let headerEnd = -1;
        let sepLen = 0;
        if (headerEndCrlf !== -1 && (headerEndLf === -1 || headerEndCrlf < headerEndLf)) {
          headerEnd = headerEndCrlf;
          sepLen = 4;
        } else if (headerEndLf !== -1) {
          headerEnd = headerEndLf;
          sepLen = 2;
        }

        if (headerEnd === -1) {
          return;
        }

        const headerText = this.buffer.subarray(0, headerEnd).toString("latin1");
        const match = /content-length\s*:\s*(\d+)/i.exec(headerText);
        if (!match) {
          // 非法头部，丢弃该行继续尝试
          const nextNl = this.buffer.indexOf("\n");
          if (nextNl === -1) {
            return;
          }
          this.buffer = this.buffer.subarray(nextNl + 1);
          continue;
        }

        const bodyLen = Number.parseInt(match[1], 10);
        const bodyStart = headerEnd + sepLen;
        if (this.buffer.length < bodyStart + bodyLen) {
          return;
        }

        const body = this.buffer.subarray(bodyStart, bodyStart + bodyLen).toString("utf8");
        this.buffer = this.buffer.subarray(bodyStart + bodyLen);
        this.tryParseJson(body, "content-length");
        continue;
      }

      // 按 NDJSON 行解析
      const nlIndex = this.buffer.indexOf("\n");
      if (nlIndex === -1) {
        // 如果整个缓冲区尚无换行符但看起来已经是完整的 JSON 对象，暂等换行符或结束
        return;
      }

      const line = this.buffer.subarray(0, nlIndex).toString("utf8").trim();
      this.buffer = this.buffer.subarray(nlIndex + 1);
      if (!line) {
        continue;
      }

      this.tryParseJson(line, "ndjson");
    }
  }

  private tryParseJson(raw: string, framing: "ndjson" | "content-length"): void {
    try {
      const parsed = JSON.parse(raw) as JsonRpcResponse;
      if (parsed && typeof parsed === "object") {
        this.onMessage(parsed, framing);
      }
    } catch {
      if (this.onNoise) {
        this.onNoise(raw);
      }
    }
  }
}

/**
 * 强力清理子进程及其子进程树，确保 Windows 与 POSIX 均无僵尸进程残留
 */
function killProcessTree(pid: number | undefined, childKill: () => void): void {
  try {
    childKill();
  } catch {
    // 忽略进程已退出的错误
  }

  if (process.platform === "win32" && typeof pid === "number" && pid > 0) {
    try {
      spawnSync("taskkill", ["/T", "/F", "/PID", String(pid)], {
        stdio: "ignore",
        windowsHide: true,
        timeout: 3000,
      });
    } catch {
      // 忽略 taskkill 失败（例如进程已自然退出）
    }
  }
}

/**
 * 从 tools/list 的 result 中安全提取工具信息数组
 */
function extractTools(result: Record<string, unknown> | undefined): McpToolInfo[] {
  if (!result || !Array.isArray(result.tools)) {
    return [];
  }

  const tools: McpToolInfo[] = [];
  for (const item of result.tools) {
    if (!item || typeof item !== "object") {
      continue;
    }
    const record = item as Record<string, unknown>;
    if (typeof record.name !== "string" || !record.name.trim()) {
      continue;
    }
    const tool: McpToolInfo = { name: record.name };
    if (typeof record.description === "string") {
      tool.description = record.description;
    }
    if (record.inputSchema && typeof record.inputSchema === "object" && !Array.isArray(record.inputSchema)) {
      tool.inputSchema = record.inputSchema as Record<string, unknown>;
    }
    tools.push(tool);
  }
  return tools;
}

/**
 * 从 HTTP 响应文本中解析 JSON-RPC 消息（兼容 application/json 与 text/event-stream）
 */
function parseHttpJsonRpc(bodyText: string, contentType: string): JsonRpcResponse | null {
  const trimmed = bodyText.trim();
  if (!trimmed) {
    return null;
  }

  if (contentType.toLowerCase().includes("text/event-stream") || trimmed.startsWith("event:") || trimmed.startsWith("data:")) {
    const lines = trimmed.split(/\r?\n/);
    const dataParts: string[] = [];
    for (const line of lines) {
      if (line.startsWith("data:")) {
        const chunk = line.slice(5).trim();
        if (chunk && chunk !== "[DONE]") {
          dataParts.push(chunk);
        }
      }
    }
    // 尝试解析最后一条或逐条拼接的数据帧
    for (let i = dataParts.length - 1; i >= 0; i -= 1) {
      try {
        const parsed = JSON.parse(dataParts[i]) as JsonRpcResponse;
        if (parsed && typeof parsed === "object" && ("result" in parsed || "error" in parsed)) {
          return parsed;
        }
      } catch {
        // 继续尝试前一条
      }
    }
    try {
      return JSON.parse(dataParts.join("\n")) as JsonRpcResponse;
    } catch {
      return null;
    }
  }

  try {
    return JSON.parse(trimmed) as JsonRpcResponse;
  } catch {
    return null;
  }
}

/**
 * 探测 HTTP / SSE MCP 服务器
 */
async function probeHttpServer(
  server: NormalizedMcpServer,
  timeoutMs: number,
  issues: DiagnosticIssue[],
  startTime: number
): Promise<ProbeResult> {
  const rawUrl = (server.url ?? "").trim();
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(rawUrl);
    if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
      throw new Error(`Unsupported protocol: ${parsedUrl.protocol}`);
    }
  } catch (err) {
    issues.push({
      code: "INVALID_URL",
      severity: "error",
      message: `Invalid MCP server URL: "${rawUrl}"`,
      fixHint: "Use a valid http:// or https:// URL in server configuration.",
    });
    return {
      server,
      status: "error",
      latencyMs: Date.now() - startTime,
      tools: [],
      issues,
      error: err instanceof Error ? err.message : String(err),
    };
  }

  const baseHeaders: Record<string, string> = {
    ...(server.headers ?? {}),
  };

  // 构建 JSON-RPC 请求头
  const rpcHeaders: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
    ...baseHeaders,
  };

  const trySseGet = async (): Promise<ProbeResult> => {
    const sseResp = await fetch(parsedUrl.toString(), {
      method: "GET",
      headers: {
        Accept: "text/event-stream, */*",
        ...baseHeaders,
      },
      signal: AbortSignal.timeout(timeoutMs),
    });

    const contentType = sseResp.headers.get("content-type") ?? "";
    // 立即释放连接，避免长连接 SSE 流阻塞
    try {
      await sseResp.body?.cancel();
    } catch {
      // 忽略取消错误
    }

    if (sseResp.status === 401 || sseResp.status === 403) {
      issues.push({
        code: "AUTH_REQUIRED",
        severity: "warn",
        message: `Endpoint reachable but returned HTTP ${sseResp.status} (authentication required).`,
        fixHint: "Configure valid authorization headers or bearer token env var.",
      });
      return {
        server,
        status: "degraded",
        latencyMs: Date.now() - startTime,
        tools: [],
        issues,
      };
    }

    if (sseResp.ok) {
      if (contentType.toLowerCase().includes("text/event-stream")) {
        issues.push({
          code: "SSE_ENDPOINT_REACHABLE",
          severity: "info",
          message: "SSE endpoint is reachable; full tool enumeration requires an active SSE session.",
        });
        return {
          server,
          status: "healthy",
          latencyMs: Date.now() - startTime,
          tools: [],
          issues,
        };
      }
      issues.push({
        code: "UNEXPECTED_CONTENT_TYPE",
        severity: "warn",
        message: `Endpoint responded HTTP ${sseResp.status} with unexpected content-type "${contentType || "none"}".`,
      });
      return {
        server,
        status: "degraded",
        latencyMs: Date.now() - startTime,
        tools: [],
        issues,
      };
    }

    issues.push({
      code: "HTTP_ERROR",
      severity: "error",
      message: `HTTP GET returned status ${sseResp.status} ${sseResp.statusText}`.trim(),
    });
    return {
      server,
      status: "error",
      latencyMs: Date.now() - startTime,
      tools: [],
      issues,
      error: `HTTP ${sseResp.status}`,
    };
  };

  try {
    // 对明确标记为 sse 的端点优先尝试 GET SSE 探测，避免部分旧 SSE 服务对 POST 返回异常
    if (server.transport === "sse") {
      return await trySseGet();
    }

    const initBody = JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: CLIENT_INFO,
      },
    });

    const initResp = await fetch(parsedUrl.toString(), {
      method: "POST",
      headers: rpcHeaders,
      body: initBody,
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (initResp.status === 401 || initResp.status === 403) {
      try {
        await initResp.body?.cancel();
      } catch {
        // 忽略取消错误
      }
      issues.push({
        code: "AUTH_REQUIRED",
        severity: "warn",
        message: `Endpoint reachable but returned HTTP ${initResp.status} (authentication required).`,
        fixHint: "Check API key, OAuth token, or Authorization header configuration.",
      });
      return {
        server,
        status: "degraded",
        latencyMs: Date.now() - startTime,
        tools: [],
        issues,
      };
    }

    if (initResp.status === 404 || initResp.status === 405) {
      try {
        await initResp.body?.cancel();
      } catch {
        // 忽略取消错误
      }
      // 某些 SSE 服务不支持 Streamable HTTP POST，回退尝试 GET
      return await trySseGet();
    }

    if (!initResp.ok) {
      try {
        await initResp.body?.cancel();
      } catch {
        // 忽略取消错误
      }
      issues.push({
        code: "HTTP_ERROR",
        severity: "error",
        message: `HTTP POST initialize returned status ${initResp.status} ${initResp.statusText}`.trim(),
      });
      return {
        server,
        status: "error",
        latencyMs: Date.now() - startTime,
        tools: [],
        issues,
        error: `HTTP ${initResp.status}`,
      };
    }

    const sessionId = initResp.headers.get("mcp-session-id");
    const initContentType = initResp.headers.get("content-type") ?? "";
    const initText = await initResp.text();
    const initMsg = parseHttpJsonRpc(initText, initContentType);

    if (!initMsg || initMsg.error || !initMsg.result) {
      issues.push({
        code: "INVALID_RPC_RESPONSE",
        severity: "warn",
        message: initMsg?.error?.message
          ? `Server returned JSON-RPC error on initialize: ${initMsg.error.message}`
          : "HTTP endpoint responded 2xx but body was not a valid MCP initialize response.",
      });
      return {
        server,
        status: "degraded",
        latencyMs: Date.now() - startTime,
        tools: [],
        issues,
      };
    }

    const protocolVersion =
      typeof initMsg.result.protocolVersion === "string" ? initMsg.result.protocolVersion : undefined;
    const rawServerInfo = initMsg.result.serverInfo;
    const serverInfo =
      rawServerInfo && typeof rawServerInfo === "object"
        ? {
            name: typeof (rawServerInfo as Record<string, unknown>).name === "string"
              ? ((rawServerInfo as Record<string, unknown>).name as string)
              : undefined,
            version: typeof (rawServerInfo as Record<string, unknown>).version === "string"
              ? ((rawServerInfo as Record<string, unknown>).version as string)
              : undefined,
          }
        : undefined;

    const sessionHeaders: Record<string, string> = sessionId
      ? { ...rpcHeaders, "Mcp-Session-Id": sessionId }
      : rpcHeaders;

    // 尝试发送 initialized 通知（忽略失败）
    try {
      const notifyResp = await fetch(parsedUrl.toString(), {
        method: "POST",
        headers: sessionHeaders,
        body: JSON.stringify({
          jsonrpc: "2.0",
          method: "notifications/initialized",
        }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      await notifyResp.body?.cancel();
    } catch {
      // 某些无状态 HTTP 服务不要求该通知
    }

    // 请求 tools/list 获取真实工具清单
    let tools: McpToolInfo[] = [];
    let status: ProbeResult["status"] = "healthy";
    try {
      const toolsResp = await fetch(parsedUrl.toString(), {
        method: "POST",
        headers: sessionHeaders,
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
          method: "tools/list",
          params: {},
        }),
        signal: AbortSignal.timeout(timeoutMs),
      });

      if (toolsResp.ok) {
        const toolsContentType = toolsResp.headers.get("content-type") ?? "";
        const toolsText = await toolsResp.text();
        const toolsMsg = parseHttpJsonRpc(toolsText, toolsContentType);
        if (toolsMsg?.result) {
          tools = extractTools(toolsMsg.result);
        } else if (toolsMsg?.error) {
          status = "degraded";
          issues.push({
            code: "TOOLS_LIST_ERROR",
            severity: "warn",
            message: `tools/list returned error: ${toolsMsg.error.message ?? "unknown error"}`,
          });
        }
      } else {
        await toolsResp.body?.cancel();
        status = "degraded";
        issues.push({
          code: "TOOLS_LIST_HTTP_ERROR",
          severity: "warn",
          message: `tools/list returned HTTP ${toolsResp.status}.`,
        });
      }
    } catch (err) {
      status = "degraded";
      issues.push({
        code: "TOOLS_LIST_FAILED",
        severity: "warn",
        message: `Connected and initialized, but tools/list failed: ${err instanceof Error ? err.message : String(err)}`,
      });
    }

    return {
      server,
      status,
      latencyMs: Date.now() - startTime,
      protocolVersion,
      serverInfo,
      tools,
      issues,
    };
  } catch (err) {
    const isTimeout =
      err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
    issues.push({
      code: isTimeout ? "TIMEOUT" : "CONNECTION_ERROR",
      severity: "error",
      message: isTimeout
        ? `HTTP probe timed out after ${timeoutMs}ms.`
        : `Failed to reach HTTP endpoint: ${err instanceof Error ? err.message : String(err)}`,
    });
    return {
      server,
      status: "error",
      latencyMs: Date.now() - startTime,
      tools: [],
      issues,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * 探测 Stdio MCP 服务器
 */
async function probeStdioServer(
  server: NormalizedMcpServer,
  opts: { timeoutMs: number; platform: NodeJS.Platform; env: NodeJS.ProcessEnv },
  issues: DiagnosticIssue[],
  startTime: number
): Promise<ProbeResult> {
  const command = (server.command ?? "").trim();
  const args = server.args ?? [];
  const mergedEnv = mergeEnv(opts.env, server.env);

  if (!command) {
    issues.push({
      code: "MISSING_COMMAND",
      severity: "error",
      message: "Stdio MCP server is missing a command.",
      fixHint: "Add a valid executable command to the server configuration.",
    });
    return {
      server,
      status: "error",
      latencyMs: Date.now() - startTime,
      tools: [],
      issues,
      error: "Missing command",
    };
  }

  // 检测 Windows 裸 npx/npm/pnpm/yarn 隐患并给出诊断提示
  if (opts.platform === "win32" && isBareWinPkgCommand(command)) {
    const lower = command.toLowerCase();
    if (lower === "npx") {
      issues.push({
        code: "WIN_BARE_NPX",
        severity: "warn",
        message: 'Windows config uses bare "npx", which fails with EINVAL on Node 24+ when spawned without a shell.',
        fixHint: 'Use "npx.cmd" or wrap with "cmd" + ["/c", "npx", ...args] for reliable cross-version startup.',
      });
    } else {
      issues.push({
        code: "WIN_BARE_PKG_CMD",
        severity: "warn",
        message: `Windows config uses bare "${command}", which may fail when spawned directly without a shell.`,
        fixHint: `Use "${command}.cmd" or wrap with "cmd" + ["/c", "${command}", ...args].`,
      });
    }
  }

  // 预检可执行文件并解析绝对路径（Windows .cmd 在 cmd.exe /d /s /c 下必须使用绝对路径，否则 %~dp0 会错误指向 cwd）
  const resolvedPath = resolveExecutablePath(command, opts.platform, mergedEnv);
  if (!resolvedPath) {
    issues.push({
      code: "CMD_NOT_FOUND",
      severity: "error",
      message: `Command "${command}" was not found in PATH or on the filesystem.`,
      fixHint: `Install "${command}" or replace it with an absolute path.`,
    });
    return {
      server,
      status: "error",
      latencyMs: Date.now() - startTime,
      tools: [],
      issues,
      error: `Command not found: ${command}`,
    };
  }

  return await new Promise<ProbeResult>((resolve) => {
    let settled = false;
    let stderrText = "";
    let protocolVersion: string | undefined;
    let serverInfo: { name?: string; version?: string } | undefined;
    let tools: McpToolInfo[] = [];
    let initialized = false;
    let noiseCount = 0;

    // 根据实际运行平台构造安全的 spawn 参数（规避 Node 24 win32 EINVAL 及 DEP0190 警告）
    const useCmdWrapper =
      needsWindowsCmdWrapper(command, process.platform) ||
      needsWindowsCmdWrapper(resolvedPath, process.platform);
    const spawnCmd = useCmdWrapper ? "cmd.exe" : command;
    const spawnArgs = useCmdWrapper
      ? ["/d", "/s", "/c", `"${[resolvedPath, ...args].map(quoteForCmdExe).join(" ")}"`]
      : args;

    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(spawnCmd, spawnArgs, {
        stdio: ["pipe", "pipe", "pipe"],
        env: mergedEnv,
        shell: false,
        windowsHide: true,
        windowsVerbatimArguments: useCmdWrapper,
      });
    } catch (err) {
      issues.push({
        code: "SPAWN_FAILED",
        severity: "error",
        message: `Failed to spawn "${command}": ${err instanceof Error ? err.message : String(err)}`,
      });
      resolve({
        server,
        status: "error",
        latencyMs: Date.now() - startTime,
        tools: [],
        issues,
        error: err instanceof Error ? err.message : String(err),
      });
      return;
    }

    const finalize = (result: ProbeResult): void => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      if (fallbackTimer) {
        clearTimeout(fallbackTimer);
      }
      try {
        child.stdin?.end();
      } catch {
        // 忽略关闭错误
      }
      killProcessTree(child.pid, () => {
        child.kill();
      });
      resolve(result);
    };

    let framing: "ndjson" | "content-length" = "ndjson";
    let receivedAnyRpc = false;
    let fallbackTimer: ReturnType<typeof setTimeout> | undefined;

    const timer = setTimeout(() => {
      issues.push({
        code: "TIMEOUT",
        severity: "error",
        message: `Server did not complete handshake within ${opts.timeoutMs}ms.`,
        fixHint: "Check if the server is hanging on network/auth prompts or increase --timeout.",
      });
      finalize({
        server,
        status: initialized ? "degraded" : "error",
        latencyMs: Date.now() - startTime,
        protocolVersion,
        serverInfo,
        tools,
        issues,
        error: `Timed out after ${opts.timeoutMs}ms`,
      });
    }, opts.timeoutMs);

    const writeJsonRpc = (payload: Record<string, unknown>, mode: "ndjson" | "content-length" = framing): void => {
      if (settled || !child.stdin || child.stdin.destroyed) {
        return;
      }
      try {
        const body = JSON.stringify(payload);
        if (mode === "content-length") {
          const byteLen = Buffer.byteLength(body, "utf8");
          child.stdin.write(`Content-Length: ${byteLen}\r\n\r\n${body}`);
        } else {
          child.stdin.write(`${body}\n`);
        }
      } catch {
        // 写入失败由 close/error 事件收尾
      }
    };

    const parser = new JsonRpcStreamParser(
      (msg, detectedFraming) => {
        if (settled) {
          return;
        }
        receivedAnyRpc = true;
        if (fallbackTimer) {
          clearTimeout(fallbackTimer);
          fallbackTimer = undefined;
        }
        // 无条件对齐服务端实际返回的帧格式，避免 fallback 触发后慢启动 NDJSON 服务被误切成 Content-Length
        framing = detectedFraming;

        if (msg.id === 1) {
          // 忽略因双帧回退重试可能收到的重复 initialize 响应
          if (initialized) {
            return;
          }
          if (msg.error) {
            issues.push({
              code: "INIT_RPC_ERROR",
              severity: "error",
              message: `initialize returned error: ${msg.error.message ?? "unknown error"}`,
            });
            finalize({
              server,
              status: "error",
              latencyMs: Date.now() - startTime,
              tools: [],
              issues,
              error: msg.error.message ?? "initialize failed",
            });
            return;
          }

          initialized = true;
          const result = msg.result ?? {};
          if (typeof result.protocolVersion === "string") {
            protocolVersion = result.protocolVersion;
          }
          if (result.serverInfo && typeof result.serverInfo === "object") {
            const info = result.serverInfo as Record<string, unknown>;
            serverInfo = {
              name: typeof info.name === "string" ? info.name : undefined,
              version: typeof info.version === "string" ? info.version : undefined,
            };
          }

          writeJsonRpc({
            jsonrpc: "2.0",
            method: "notifications/initialized",
          });
          writeJsonRpc({
            jsonrpc: "2.0",
            id: 2,
            method: "tools/list",
            params: {},
          });
          return;
        }

        if (msg.id === 2) {
          if (msg.error) {
            issues.push({
              code: "TOOLS_LIST_ERROR",
              severity: "warn",
              message: `tools/list returned error: ${msg.error.message ?? "unknown error"}`,
            });
            finalize({
              server,
              status: "degraded",
              latencyMs: Date.now() - startTime,
              protocolVersion,
              serverInfo,
              tools: [],
              issues,
            });
            return;
          }

          tools = extractTools(msg.result);
          const hasWarn = issues.some((issue) => issue.severity === "warn");
          finalize({
            server,
            status: hasWarn ? "degraded" : "healthy",
            latencyMs: Date.now() - startTime,
            protocolVersion,
            serverInfo,
            tools,
            issues,
          });
        }
      },
      () => {
        noiseCount += 1;
        if (noiseCount === 1) {
          issues.push({
            code: "STDOUT_NOISE",
            severity: "warn",
            message: "Server printed non-JSON output to stdout, which can break strict MCP clients.",
            fixHint: "Direct all logs and banners to stderr instead of stdout.",
          });
        }
      }
    );

    child.stdout?.on("data", (chunk: Buffer) => {
      parser.push(chunk);
    });

    child.stderr?.on("data", (chunk: Buffer) => {
      if (stderrText.length < 2000) {
        stderrText += chunk.toString("utf8");
      }
    });

    child.on("error", (err) => {
      issues.push({
        code: "SPAWN_ERROR",
        severity: "error",
        message: `Process error: ${err.message}`,
      });
      finalize({
        server,
        status: "error",
        latencyMs: Date.now() - startTime,
        tools: [],
        issues,
        error: err.message,
      });
    });

    child.on("close", (code, signal) => {
      if (settled) {
        return;
      }
      const stderrSnippet = stderrText.trim().split(/\r?\n/).slice(-3).join(" | ").slice(0, 300);
      const exitDesc = code !== null ? `code ${code}` : `signal ${signal ?? "unknown"}`;
      issues.push({
        code: "CRASH_EXIT",
        severity: "error",
        message: `Server exited unexpectedly (${exitDesc}) before completing tools/list.${stderrSnippet ? ` stderr: ${stderrSnippet}` : ""}`,
        fixHint: "Run the server command manually in a terminal to inspect startup errors.",
      });
      finalize({
        server,
        status: "error",
        latencyMs: Date.now() - startTime,
        protocolVersion,
        serverInfo,
        tools,
        issues,
        error: `Exited with ${exitDesc}${stderrSnippet ? `: ${stderrSnippet}` : ""}`,
      });
    });

    // 发送初始握手请求（默认 NDJSON；若短时间无响应则自动回退尝试 Content-Length 帧格式）
    const initPayload = {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: CLIENT_INFO,
      },
    };
    writeJsonRpc(initPayload, "ndjson");

    if (opts.timeoutMs >= 300) {
      const fallbackDelayMs = Math.min(1500, Math.max(200, Math.floor(opts.timeoutMs * 0.35)));
      fallbackTimer = setTimeout(() => {
        fallbackTimer = undefined;
        if (!settled && !receivedAnyRpc && !initialized) {
          // 仅临时以 Content-Length 重发 initialize，不提前覆盖 framing；真正 framing 由服务端响应决定
          writeJsonRpc(initPayload, "content-length");
        }
      }, fallbackDelayMs);
    }
  });
}

/**
 * 探测单个 MCP 服务器（绝不抛出未捕获异常）
 */
export async function probeServer(
  server: NormalizedMcpServer,
  opts?: ProbeOptions
): Promise<ProbeResult> {
  const startTime = Date.now();
  const timeoutMs = opts?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const platform = opts?.platform ?? process.platform;
  const env = opts?.env ?? process.env;
  const issues: DiagnosticIssue[] = [];

  try {
    if (server.disabled) {
      issues.push({
        code: "SERVER_DISABLED",
        severity: "info",
        message: "Server is disabled in client configuration; probe skipped.",
      });
      return {
        server,
        status: "skipped",
        latencyMs: Date.now() - startTime,
        tools: [],
        issues,
      };
    }

    if (server.transport === "http" || server.transport === "sse" || (!server.command && server.url)) {
      return await probeHttpServer(server, timeoutMs, issues, startTime);
    }

    if (server.transport === "stdio" || server.command) {
      return await probeStdioServer(server, { timeoutMs, platform, env }, issues, startTime);
    }

    issues.push({
      code: "UNKNOWN_TRANSPORT",
      severity: "error",
      message: "Unable to determine server transport (neither command nor url configured).",
      fixHint: 'Provide a "command" (stdio) or "url" (http/sse) in server configuration.',
    });
    return {
      server,
      status: "error",
      latencyMs: Date.now() - startTime,
      tools: [],
      issues,
      error: "Unknown transport",
    };
  } catch (err) {
    issues.push({
      code: "PROBE_INTERNAL_ERROR",
      severity: "error",
      message: err instanceof Error ? err.message : String(err),
    });
    return {
      server,
      status: "error",
      latencyMs: Date.now() - startTime,
      tools: [],
      issues,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * 批量运行并发探测，限制最大并发数避免系统资源突刺
 */
async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<R>
): Promise<R[]> {
  if (items.length === 0) {
    return [];
  }
  const results = new Array<R>(items.length);
  let nextIndex = 0;
  const workerCount = Math.min(limit, items.length);

  const runners = Array.from({ length: workerCount }, async () => {
    while (nextIndex < items.length) {
      const current = nextIndex;
      nextIndex += 1;
      results[current] = await worker(items[current]);
    }
  });

  await Promise.all(runners);
  return results;
}

/**
 * 对所有（或指定）客户端中发现的 MCP 服务器执行健康体检
 */
export async function runDoctor(
  options?: DiscoveryOptions & { timeoutMs?: number }
): Promise<DoctorReport> {
  const clients = discoverAllClients(options);
  const servers: NormalizedMcpServer[] = [];
  for (const client of clients) {
    servers.push(...client.servers);
  }

  const results = await mapWithConcurrency(servers, MAX_CONCURRENCY, (server) =>
    probeServer(server, {
      timeoutMs: options?.timeoutMs,
      platform: options?.platform,
      env: options?.env,
    })
  );

  const summary = {
    total: results.length,
    healthy: 0,
    degraded: 0,
    error: 0,
    skipped: 0,
  };

  for (const result of results) {
    summary[result.status] += 1;
  }

  return {
    timestamp: new Date().toISOString(),
    results,
    summary,
  };
}
