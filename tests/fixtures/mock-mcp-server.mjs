#!/usr/bin/env node
// 用于自动化测试的模拟 MCP Server（支持 NDJSON / Content-Length / 超时挂起 / 立即崩溃）

const mode = process.argv[2] ?? "normal";

if (mode === "crash") {
  process.stderr.write("模拟启动崩溃\n");
  process.exit(1);
}

if (mode === "slow") {
  // 保持进程存活但不响应任何请求，用于验证超时与清理
  const timer = setInterval(() => {}, 60_000);
  process.on("SIGTERM", () => {
    clearInterval(timer);
    process.exit(0);
  });
  process.on("SIGINT", () => {
    clearInterval(timer);
    process.exit(0);
  });
  // 不继续绑定正常 RPC 处理逻辑
} else {
  const useContentLength = mode === "content-length";
  const slowInitDelayMs = mode === "slow-init" ? 1700 : 0;

  // 构造 3 个贴近真实场景的工具，其中第三个含较大 Schema 便于 token 估算测试
  const MOCK_TOOLS = [
    {
      name: "search_documents",
      description: "Search indexed workspace documents by keyword or semantic query.",
      inputSchema: {
        type: "object",
        properties: {
          query: { type: "string", description: "Search keyword or natural language phrase." },
          limit: { type: "integer", description: "Maximum number of results to return.", default: 10 },
        },
        required: ["query"],
      },
    },
    {
      name: "get_service_status",
      description: "Retrieve current runtime status and uptime metrics for a target service.",
      inputSchema: {
        type: "object",
        properties: {
          serviceId: { type: "string", description: "Identifier of the target service." },
          includeHistory: { type: "boolean", description: "Whether to include recent status transitions." },
        },
        required: ["serviceId"],
      },
    },
    {
      name: "analyze_repository_graph",
      description:
        "Analyze dependency relationships, module boundaries, API contracts, circular references, complexity hotspots, and ownership metadata across a multi-package repository. Returns structured metrics, node rankings, edge weights, and actionable refactoring recommendations for engineering teams.",
      inputSchema: {
        type: "object",
        properties: {
          rootPath: {
            type: "string",
            description: "Absolute or workspace-relative path to the repository root directory to scan.",
          },
          includePatterns: {
            type: "array",
            items: { type: "string" },
            description: "Glob patterns specifying source files and packages to include in the dependency graph.",
          },
          excludePatterns: {
            type: "array",
            items: { type: "string" },
            description: "Glob patterns specifying generated directories, caches, or fixtures to exclude.",
          },
          depth: {
            type: "integer",
            description: "Maximum traversal depth from entry point modules when computing transitive dependencies.",
            default: 6,
          },
          metrics: {
            type: "array",
            items: {
              type: "string",
              enum: [
                "cyclomatic-complexity",
                "afferent-coupling",
                "efferent-coupling",
                "instability-index",
                "circular-dependencies",
                "orphan-modules",
                "public-surface-size",
                "bundle-weight-estimate",
              ],
            },
            description: "List of static analysis metrics to compute for each node in the dependency graph.",
          },
          format: {
            type: "string",
            enum: ["summary", "detailed", "adjacency-list", "dot"],
            description: "Output serialization format for the computed repository dependency graph report.",
            default: "detailed",
          },
          compareRef: {
            type: "string",
            description: "Optional Git revision or tag to compare graph metrics against for drift detection.",
          },
          thresholds: {
            type: "object",
            description: "Optional warning thresholds applied when classifying module coupling and complexity.",
            properties: {
              maxFanIn: { type: "integer", description: "Upper bound for incoming dependencies before warning." },
              maxFanOut: { type: "integer", description: "Upper bound for outgoing dependencies before warning." },
              maxCycleLength: { type: "integer", description: "Maximum tolerated cycle length in modules." },
              maxComplexityScore: { type: "number", description: "Maximum complexity index before flagging." },
            },
          },
        },
        required: ["rootPath"],
      },
    },
  ];

  function sendMessage(payload) {
    const json = JSON.stringify(payload);
    if (useContentLength) {
      const byteLength = Buffer.byteLength(json, "utf8");
      process.stdout.write(`Content-Length: ${byteLength}\r\n\r\n${json}`);
    } else {
      process.stdout.write(`${json}\n`);
    }
  }

  function handleMessage(msg) {
    if (!msg || typeof msg !== "object") return;
    const { id, method } = msg;

    // 通知消息不需要响应
    if (id === undefined || id === null) {
      return;
    }

    if (method === "initialize") {
      const reply = () => {
        sendMessage({
          jsonrpc: "2.0",
          id,
          result: {
            protocolVersion: "2024-11-05",
            capabilities: { tools: {} },
            serverInfo: {
              name: "mock-mcp-server",
              version: "1.0.0",
            },
          },
        });
      };
      if (slowInitDelayMs > 0) {
        setTimeout(reply, slowInitDelayMs);
      } else {
        reply();
      }
      return;
    }

    if (method === "ping") {
      sendMessage({ jsonrpc: "2.0", id, result: {} });
      return;
    }

    if (method === "tools/list") {
      sendMessage({
        jsonrpc: "2.0",
        id,
        result: { tools: MOCK_TOOLS },
      });
      return;
    }

    if (method === "tools/call") {
      sendMessage({
        jsonrpc: "2.0",
        id,
        result: {
          content: [{ type: "text", text: JSON.stringify({ ok: true, mode }) }],
        },
      });
      return;
    }

    sendMessage({
      jsonrpc: "2.0",
      id,
      error: {
        code: -32601,
        message: `Method not found: ${String(method)}`,
      },
    });
  }

  if (useContentLength) {
    let buffer = Buffer.alloc(0);
    process.stdin.on("data", (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      while (true) {
        const headerEnd = buffer.indexOf("\r\n\r\n");
        if (headerEnd === -1) break;
        const headerStr = buffer.subarray(0, headerEnd).toString("ascii");
        const match = /Content-Length:\s*(\d+)/i.exec(headerStr);
        if (!match) {
          buffer = buffer.subarray(headerEnd + 4);
          continue;
        }
        const length = Number.parseInt(match[1], 10);
        const bodyStart = headerEnd + 4;
        if (buffer.length < bodyStart + length) break;
        const bodyStr = buffer.subarray(bodyStart, bodyStart + length).toString("utf8");
        buffer = buffer.subarray(bodyStart + length);
        try {
          handleMessage(JSON.parse(bodyStr));
        } catch {
          // 忽略测试中的损坏帧
        }
      }
    });
  } else {
    let lineBuf = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk) => {
      lineBuf += chunk;
      const lines = lineBuf.split(/\r?\n/);
      lineBuf = lines.pop() ?? "";
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        try {
          handleMessage(JSON.parse(trimmed));
        } catch {
          // 忽略损坏行
        }
      }
    });
  }

  process.stdin.on("end", () => {
    process.exit(0);
  });
}
