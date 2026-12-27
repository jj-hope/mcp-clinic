/**
 * 零依赖 Stdio JSON-RPC 2.0 MCP Server
 * 自动识别 NDJSON 与 Content-Length 两种帧格式并按匹配格式响应
 * 注意：stdout 仅允许输出 JSON-RPC 协议帧，所有诊断信息必须输出到 stderr
 */

import { CLIENT_IDS } from "./adapters/index.js";
import { runAudit } from "./core/audit.js";
import { runDoctor } from "./core/probe.js";
import { listProfiles, useProfile } from "./core/profile.js";
import { runScan } from "./core/scan.js";
import type { ClientId, DiscoveryOptions, McpToolInfo } from "./types.js";

type FramingMode = "ndjson" | "content-length";

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: string | number | null;
  result?: unknown;
  error?: {
    code: number;
    message: string;
    data?: unknown;
  };
}

export interface StartMcpServerOptions {
  /** 自定义用户主目录（便于隔离测试） */
  homeDir?: string;
  /** 自定义状态目录（profiles / backups） */
  stateDir?: string;
  /** 自定义工作目录 */
  cwd?: string;
  /** 输入流，默认 process.stdin */
  input?: NodeJS.ReadableStream;
  /** 输出流，默认 process.stdout */
  output?: NodeJS.WritableStream;
  /** 服务版本号，默认 0.1.0 */
  version?: string;
}

const MCP_PROTOCOL_VERSION = "2024-11-05";

/** 对外暴露的 5 个 MCP 工具定义 */
const MCP_TOOLS: McpToolInfo[] = [
  {
    name: "scan_agents",
    description:
      "Discover installed AI coding clients, MCP servers, skills, parse errors, and cross-client config drift.",
    inputSchema: {
      type: "object",
      properties: {
        clients: {
          type: "array",
          items: { type: "string", enum: [...CLIENT_IDS] },
          description: "Optional list of client IDs to filter.",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "doctor_mcp",
    description:
      "Probe configured MCP servers (stdio and HTTP/SSE) and return health status, latency, discovered tools, and fix hints.",
    inputSchema: {
      type: "object",
      properties: {
        clients: {
          type: "array",
          items: { type: "string", enum: [...CLIENT_IDS] },
          description: "Optional list of client IDs to filter.",
        },
        timeoutMs: {
          type: "number",
          minimum: 100,
          description: "Per-server probe timeout in milliseconds.",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "audit_tokens",
    description:
      "Audit estimated MCP tool-schema token consumption and detect hardcoded secrets (always masked).",
    inputSchema: {
      type: "object",
      properties: {
        clients: {
          type: "array",
          items: { type: "string", enum: [...CLIENT_IDS] },
          description: "Optional list of client IDs to filter.",
        },
        probe: {
          type: "boolean",
          description:
            "When true, perform live tools/list probes for exact tool schema sizes; otherwise estimate from config metadata.",
        },
        timeoutMs: {
          type: "number",
          minimum: 100,
          description: "Per-server probe timeout in milliseconds when probe is true.",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "list_profiles",
    description: "List all saved MCP server profiles stored in mcp-clinic state directory.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: "switch_profile",
    description:
      "Switch clients to a saved MCP profile. Defaults to dryRun=true for safety; creates automatic backups when dryRun=false.",
    inputSchema: {
      type: "object",
      required: ["name"],
      properties: {
        name: {
          type: "string",
          description: "Profile name to activate.",
        },
        clients: {
          type: "array",
          items: { type: "string", enum: [...CLIENT_IDS] },
          description: "Optional list of client IDs to limit the switch.",
        },
        dryRun: {
          type: "boolean",
          default: true,
          description: "Preview changes without modifying config files (defaults to true).",
        },
      },
      additionalProperties: false,
    },
  },
];

function parseClientIds(value: unknown): ClientId[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) {
    throw new Error("Parameter 'clients' must be an array of client IDs.");
  }
  const validSet = new Set<string>(CLIENT_IDS);
  const result: ClientId[] = [];
  for (const item of value) {
    if (typeof item !== "string" || !validSet.has(item)) {
      throw new Error(
        `Invalid client ID: ${String(item)}. Valid values: ${CLIENT_IDS.join(", ")}`,
      );
    }
    result.push(item as ClientId);
  }
  return result.length > 0 ? result : undefined;
}

function parseTimeoutMs(value: unknown): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isFinite(value) || value < 100) {
    throw new Error("Parameter 'timeoutMs' must be a number >= 100.");
  }
  return Math.floor(value);
}

function buildDiscoveryOptions(
  serverOptions: StartMcpServerOptions,
  clients?: ClientId[],
): DiscoveryOptions {
  const opts: DiscoveryOptions = {};
  if (serverOptions.homeDir) opts.homeDir = serverOptions.homeDir;
  if (serverOptions.cwd) opts.cwd = serverOptions.cwd;
  if (clients && clients.length > 0) opts.clients = clients;
  return opts;
}

function formatFrame(payload: JsonRpcResponse, framing: FramingMode): Buffer {
  const json = JSON.stringify(payload);
  if (framing === "content-length") {
    const body = Buffer.from(json, "utf8");
    const header = Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, "ascii");
    return Buffer.concat([header, body]);
  }
  return Buffer.from(`${json}\n`, "utf8");
}

function logStderr(message: string): void {
  process.stderr.write(`[mcp-clinic serve] ${message}\n`);
}

async function executeTool(
  name: string,
  rawArgs: Record<string, unknown>,
  serverOptions: StartMcpServerOptions,
): Promise<unknown> {
  switch (name) {
    case "scan_agents": {
      const clients = parseClientIds(rawArgs.clients);
      return await runScan(buildDiscoveryOptions(serverOptions, clients));
    }
    case "doctor_mcp": {
      const clients = parseClientIds(rawArgs.clients);
      const timeoutMs = parseTimeoutMs(rawArgs.timeoutMs);
      return await runDoctor({
        ...buildDiscoveryOptions(serverOptions, clients),
        timeoutMs,
      });
    }
    case "audit_tokens": {
      const clients = parseClientIds(rawArgs.clients);
      const timeoutMs = parseTimeoutMs(rawArgs.timeoutMs);
      if (rawArgs.probe !== undefined && typeof rawArgs.probe !== "boolean") {
        throw new Error("Parameter 'probe' must be a boolean.");
      }
      return await runAudit({
        ...buildDiscoveryOptions(serverOptions, clients),
        probe: Boolean(rawArgs.probe),
        timeoutMs,
      });
    }
    case "list_profiles": {
      return await listProfiles({
        ...buildDiscoveryOptions(serverOptions),
        stateDir: serverOptions.stateDir,
      });
    }
    case "switch_profile": {
      if (typeof rawArgs.name !== "string" || rawArgs.name.trim().length === 0) {
        throw new Error("Parameter 'name' must be a non-empty string.");
      }
      const clients = parseClientIds(rawArgs.clients);
      if (rawArgs.dryRun !== undefined && typeof rawArgs.dryRun !== "boolean") {
        throw new Error("Parameter 'dryRun' must be a boolean.");
      }
      // 安全默认值：未显式传入 dryRun 时强制 dryRun=true
      const dryRun = rawArgs.dryRun ?? true;
      return await useProfile(rawArgs.name.trim(), {
        ...buildDiscoveryOptions(serverOptions, clients),
        stateDir: serverOptions.stateDir,
        dryRun,
      });
    }
    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

/** 启动 Stdio JSON-RPC 2.0 MCP Server */
export async function startMcpServer(
  options: StartMcpServerOptions = {},
): Promise<void> {
  const input = options.input ?? process.stdin;
  const output = options.output ?? process.stdout;
  const version = options.version ?? "0.1.0";

  let framing: FramingMode | null = null;
  let buffer = Buffer.alloc(0);
  let processingChain = Promise.resolve();

  const sendResponse = (response: JsonRpcResponse): void => {
    const mode = framing ?? "ndjson";
    output.write(formatFrame(response, mode));
  };

  const handleMessage = async (rawText: string): Promise<void> => {
    let msg: JsonRpcRequest;
    try {
      const parsed: unknown = JSON.parse(rawText);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        sendResponse({
          jsonrpc: "2.0",
          id: null,
          error: { code: -32600, message: "Invalid Request" },
        });
        return;
      }
      msg = parsed as JsonRpcRequest;
    } catch {
      sendResponse({
        jsonrpc: "2.0",
        id: null,
        error: { code: -32700, message: "Parse error" },
      });
      return;
    }

    const hasId = Object.prototype.hasOwnProperty.call(msg, "id") && msg.id !== undefined;
    const id = hasId ? (msg.id as string | number | null) : null;

    if (typeof msg.method !== "string") {
      if (hasId) {
        sendResponse({
          jsonrpc: "2.0",
          id,
          error: { code: -32600, message: "Invalid Request: missing method" },
        });
      }
      return;
    }

    // 通知消息不需要响应
    if (!hasId || msg.method === "notifications/initialized") {
      return;
    }

    const params =
      msg.params && typeof msg.params === "object" && !Array.isArray(msg.params)
        ? msg.params
        : {};

    switch (msg.method) {
      case "initialize": {
        sendResponse({
          jsonrpc: "2.0",
          id,
          result: {
            protocolVersion: MCP_PROTOCOL_VERSION,
            capabilities: { tools: {} },
            serverInfo: { name: "mcp-clinic", version },
          },
        });
        return;
      }
      case "ping": {
        sendResponse({ jsonrpc: "2.0", id, result: {} });
        return;
      }
      case "tools/list": {
        sendResponse({
          jsonrpc: "2.0",
          id,
          result: { tools: MCP_TOOLS },
        });
        return;
      }
      case "tools/call": {
        const toolName = typeof params.name === "string" ? params.name : "";
        const toolArgs =
          params.arguments &&
          typeof params.arguments === "object" &&
          !Array.isArray(params.arguments)
            ? (params.arguments as Record<string, unknown>)
            : {};

        try {
          const data = await executeTool(toolName, toolArgs, options);
          sendResponse({
            jsonrpc: "2.0",
            id,
            result: {
              content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
            },
          });
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          sendResponse({
            jsonrpc: "2.0",
            id,
            result: {
              content: [
                { type: "text", text: JSON.stringify({ error: message }, null, 2) },
              ],
              isError: true,
            },
          });
        }
        return;
      }
      default: {
        sendResponse({
          jsonrpc: "2.0",
          id,
          error: { code: -32601, message: `Method not found: ${msg.method}` },
        });
      }
    }
  };

  const enqueueMessage = (rawText: string): void => {
    processingChain = processingChain
      .then(() => handleMessage(rawText))
      .catch((err: unknown) => {
        const message = err instanceof Error ? err.message : String(err);
        logStderr(`Unhandled message error: ${message}`);
      });
  };

  const drainBuffer = (): void => {
    while (buffer.length > 0) {
      if (framing === null) {
        const preview = buffer.toString("ascii", 0, Math.min(buffer.length, 64));
        const trimmed = preview.trimStart();
        if (trimmed.length === 0) {
          // 跳过前导空白，避免误判协议帧
          const firstNonWs = buffer.findIndex(
            (byte) => byte !== 0x20 && byte !== 0x09 && byte !== 0x0d && byte !== 0x0a,
          );
          if (firstNonWs === -1) {
            buffer = Buffer.alloc(0);
            return;
          }
          buffer = buffer.subarray(firstNonWs);
          continue;
        }
        if (/^content-length\s*:/i.test(trimmed)) {
          framing = "content-length";
        } else {
          // 若首行尚未结束且可能是 Content-Length 前缀，继续等待更多字节
          const lower = trimmed.toLowerCase();
          if (
            "content-length:".startsWith(lower) &&
            !buffer.includes(0x0a) &&
            !buffer.includes(0x7b)
          ) {
            return;
          }
          framing = "ndjson";
        }
      }

      if (framing === "content-length") {
        let headerEnd = buffer.indexOf("\r\n\r\n");
        let delimiterLen = 4;
        if (headerEnd === -1) {
          headerEnd = buffer.indexOf("\n\n");
          delimiterLen = 2;
        }
        if (headerEnd === -1) return;

        const headerText = buffer.subarray(0, headerEnd).toString("ascii");
        const match = headerText.match(/content-length\s*:\s*(\d+)/i);
        if (!match) {
          logStderr("Malformed Content-Length header; dropping frame.");
          buffer = buffer.subarray(headerEnd + delimiterLen);
          continue;
        }

        const contentLength = Number.parseInt(match[1], 10);
        const totalLength = headerEnd + delimiterLen + contentLength;
        if (buffer.length < totalLength) return;

        const body = buffer
          .subarray(headerEnd + delimiterLen, totalLength)
          .toString("utf8");
        buffer = buffer.subarray(totalLength);
        enqueueMessage(body);
      } else {
        const newlineIdx = buffer.indexOf(0x0a);
        if (newlineIdx === -1) return;

        const line = buffer.subarray(0, newlineIdx).toString("utf8").trim();
        buffer = buffer.subarray(newlineIdx + 1);
        if (line.length > 0) {
          enqueueMessage(line);
        }
      }
    }
  };

  await new Promise<void>((resolve) => {
    input.on("data", (chunk: Buffer | string) => {
      const incoming = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
      buffer = Buffer.concat([buffer, incoming]);
      drainBuffer();
    });

    input.on("end", () => {
      // 若 NDJSON 模式在 EOF 时仍有未换行的残留 JSON，尝试处理一次
      if ((framing === null || framing === "ndjson") && buffer.length > 0) {
        const tail = buffer.toString("utf8").trim();
        buffer = Buffer.alloc(0);
        if (tail.length > 0 && tail.startsWith("{")) {
          enqueueMessage(tail);
        }
      }
      processingChain.finally(() => resolve());
    });

    input.on("error", (err) => {
      logStderr(`Input stream error: ${err.message}`);
      processingChain.finally(() => resolve());
    });
  });
}
