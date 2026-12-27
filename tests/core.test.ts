import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { discoverClient, getPrimaryConfigPath } from "../src/adapters/index.js";
import { auditSecrets, estimateTextTokens, runAudit } from "../src/core/audit.js";
import { probeServer, runDoctor } from "../src/core/probe.js";
import { diffProfile, listProfiles, saveProfile, useProfile } from "../src/core/profile.js";
import { renderAuditHtmlReport } from "../src/core/report-html.js";
import { runScan } from "../src/core/scan.js";
import { runSync } from "../src/core/sync.js";
import type { NormalizedMcpServer } from "../src/types.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MOCK_SERVER = path.join(__dirname, "fixtures", "mock-mcp-server.mjs");

function makeTempDir(prefix = "mcp-clinic-core-"): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeFile(filePath: string, content: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, "utf8");
}

describe("核心模块 scan / doctor / audit / html / profile / sync", () => {
  let homeDir: string;
  let cwdDir: string;
  let stateDir: string;
  let backupDir: string;

  beforeEach(() => {
    homeDir = makeTempDir("mcp-clinic-core-home-");
    cwdDir = makeTempDir("mcp-clinic-core-cwd-");
    stateDir = makeTempDir("mcp-clinic-core-state-");
    backupDir = makeTempDir("mcp-clinic-core-backup-");
  });

  afterEach(() => {
    fs.rmSync(homeDir, { recursive: true, force: true });
    fs.rmSync(cwdDir, { recursive: true, force: true });
    fs.rmSync(stateDir, { recursive: true, force: true });
    fs.rmSync(backupDir, { recursive: true, force: true });
  });

  it("runScan 能检测跨客户端重复服务并准确标记漂移原因", async () => {
    writeFile(
      path.join(homeDir, ".cursor", "mcp.json"),
      JSON.stringify({
        mcpServers: {
          shared: { command: "node", args: ["v1.js"] },
          identical: { command: "node", args: ["same.js"] },
        },
      })
    );
    writeFile(
      path.join(homeDir, ".gemini", "settings.json"),
      JSON.stringify({
        mcpServers: {
          shared: { command: "node", args: ["v2.js"] },
          identical: { command: "node", args: ["same.js"] },
        },
      })
    );

    const report = await runScan({
      homeDir,
      cwd: cwdDir,
      platform: "linux",
      env: {},
      clients: ["cursor", "gemini-cli"],
    });

    expect(report.totalClientsDetected).toBe(2);
    expect(report.totalServers).toBe(4);
    expect(report.duplicates).toHaveLength(2);

    const shared = report.duplicates.find((d) => d.name === "shared");
    const identical = report.duplicates.find((d) => d.name === "identical");
    expect(shared?.drifted).toBe(true);
    expect(shared?.driftReasons.length).toBeGreaterThan(0);
    expect(identical?.drifted).toBe(false);
  });

  it("probeServer 支持 NDJSON、Content-Length、超时终止、崩溃检测、禁用跳过及 Windows npx 告警", async () => {
    const baseServer = (name: string, mode: string, extra?: Partial<NormalizedMcpServer>): NormalizedMcpServer => ({
      name,
      clientId: "cursor",
      sourcePath: path.join(homeDir, ".cursor", "mcp.json"),
      transport: "stdio",
      command: process.execPath,
      args: [MOCK_SERVER, mode],
      ...extra,
    });

    // 正常 NDJSON
    const ok = await probeServer(baseServer("ndjson-srv", "normal"), { timeoutMs: 5000 });
    expect(ok.status).toBe("healthy");
    expect(ok.tools).toHaveLength(3);
    expect(ok.protocolVersion).toBe("2024-11-05");
    expect(ok.serverInfo?.name).toBe("mock-mcp-server");

    // 正常 Content-Length
    const cl = await probeServer(baseServer("cl-srv", "content-length"), { timeoutMs: 5000 });
    expect(cl.status).toBe("healthy");
    expect(cl.tools).toHaveLength(3);

    // 慢启动 NDJSON（超过 Content-Length fallback 定时器后仍应锁定回 NDJSON）
    const slowInit = await probeServer(baseServer("slow-init-srv", "slow-init"), { timeoutMs: 6000 });
    expect(slowInit.status).toBe("healthy");
    expect(slowInit.tools).toHaveLength(3);

    // 超时挂起（应快速超时并清理子进程）
    const slowStart = Date.now();
    const slow = await probeServer(baseServer("slow-srv", "slow"), { timeoutMs: 500 });
    const slowElapsed = Date.now() - slowStart;
    expect(slow.status).toBe("error");
    expect(slow.issues.some((i) => i.code.includes("TIMEOUT"))).toBe(true);
    expect(slowElapsed).toBeLessThan(5000);

    // 立即崩溃
    const crash = await probeServer(baseServer("crash-srv", "crash"), { timeoutMs: 3000 });
    expect(crash.status).toBe("error");
    expect(crash.issues.some((i) => i.code.includes("CRASH") || i.severity === "error")).toBe(true);

    // 禁用跳过
    const disabled = await probeServer(baseServer("off-srv", "normal", { disabled: true }), { timeoutMs: 3000 });
    expect(disabled.status).toBe("skipped");
    expect(disabled.issues.some((i) => i.code.includes("DISABLED"))).toBe(true);

    // Windows 下裸 npx 告警检测（通过 runDoctor 或 probeServer 模拟 platform: "win32"）
    const npxServer: NormalizedMcpServer = {
      name: "bare-npx",
      clientId: "cursor",
      sourcePath: path.join(homeDir, ".cursor", "mcp.json"),
      transport: "stdio",
      command: "npx",
      args: ["--version"],
    };
    const npxRes = await probeServer(npxServer, { timeoutMs: 3000, platform: "win32" });
    expect(npxRes.issues.some((i) => i.code === "WIN_BARE_NPX")).toBe(true);
  }, 15_000);

  it("probeServer 支持本地 HTTP mock MCP 服务探测（含正常 200 与 401 鉴权提示）", async () => {
    const server = http.createServer((req, res) => {
      if (req.url === "/mcp-ok") {
        let body = "";
        req.on("data", (chunk) => {
          body += chunk;
        });
        req.on("end", () => {
          const parsed = JSON.parse(body || "{}") as { id?: number; method?: string };
          res.writeHead(200, { "Content-Type": "application/json" });
          if (parsed.method === "tools/list") {
            res.end(
              JSON.stringify({
                jsonrpc: "2.0",
                id: parsed.id ?? 1,
                result: { tools: [{ name: "ping_http", description: "HTTP mock tool", inputSchema: { type: "object" } }] },
              })
            );
            return;
          }
          res.end(
            JSON.stringify({
              jsonrpc: "2.0",
              id: parsed.id ?? 1,
              result: {
                protocolVersion: "2024-11-05",
                capabilities: { tools: {} },
                serverInfo: { name: "http-mock", version: "0.1.0" },
              },
            })
          );
        });
        return;
      }

      res.writeHead(401, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "unauthorized" }));
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const address = server.address();
    if (!address || typeof address === "string") {
      server.close();
      throw new Error("无法获取本地测试端口");
    }

    try {
      const okRes = await probeServer(
        {
          name: "http-ok",
          clientId: "cursor",
          sourcePath: "mock.json",
          transport: "http",
          url: `http://127.0.0.1:${address.port}/mcp-ok`,
        },
        { timeoutMs: 3000 }
      );
      expect(["healthy", "degraded"]).toContain(okRes.status);

      const authRes = await probeServer(
        {
          name: "http-401",
          clientId: "cursor",
          sourcePath: "mock.json",
          transport: "http",
          url: `http://127.0.0.1:${address.port}/mcp-auth`,
        },
        { timeoutMs: 3000 }
      );
      expect(authRes.status).toBe("degraded");
      expect(authRes.issues.length).toBeGreaterThan(0);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("runDoctor 汇总统计正确", async () => {
    writeFile(
      path.join(homeDir, ".cursor", "mcp.json"),
      JSON.stringify({
        mcpServers: {
          good: { command: process.execPath, args: [MOCK_SERVER, "normal"] },
          bad: { command: process.execPath, args: [MOCK_SERVER, "crash"] },
          off: { command: process.execPath, args: [MOCK_SERVER, "normal"], disabled: true },
        },
      })
    );

    const doctor = await runDoctor({
      homeDir,
      cwd: cwdDir,
      platform: "linux",
      env: {},
      clients: ["cursor"],
      timeoutMs: 5000,
    });

    expect(doctor.summary.total).toBe(3);
    expect(doctor.summary.healthy).toBe(1);
    expect(doctor.summary.error).toBe(1);
    expect(doctor.summary.skipped).toBe(1);
  });

  it("estimateTextTokens 与 auditSecrets（绝不泄露明文 secret 且跳过占位符）", () => {
    expect(estimateTextTokens("")).toBe(0);
    expect(estimateTextTokens("hello world")).toBeGreaterThan(0);
    expect(estimateTextTokens("你好世界")).toBeGreaterThan(estimateTextTokens("ab"));

    // 运行时拼接合成假凭证，避免源码出现敏感字面量
    const fakeGh = "ghp_" + "DemoNotRealToken00000000000000009999";
    const fakeSk = "sk-" + "DemoOpenAiKeyNotReal1234567890abcdef";
    const fakeAws = "AKIA" + "0123456789ABCDEF";
    const fakeGcp = "AIza" + "DemoFakeKey01234567890123456789012345";
    const fakeBearer = "Bearer " + "DemoBearerTokenValueNotReal987654";
    const fakeEnvSecret = "super_plain_" + "value_not_real_123456";

    const servers: NormalizedMcpServer[] = [
      {
        name: "leaky-srv",
        clientId: "cursor",
        sourcePath: "mock.json",
        transport: "http",
        url: "https://example.com/mcp",
        env: {
          GITHUB_TOKEN: fakeGh,
          OPENAI_KEY: fakeSk,
          AWS_KEY: fakeAws,
          GCP_KEY: fakeGcp,
          CUSTOM_PASSWORD: fakeEnvSecret,
          SAFE_VAR: "${MY_TOKEN}",
          SAFE_DOLLAR: "$OTHER_SECRET",
          SAFE_ANGLE: "<YOUR_API_KEY>",
          SAFE_PREFIX: "your-api-key-here",
        },
        headers: {
          Authorization: fakeBearer,
        },
      },
    ];

    const findings = auditSecrets(servers);
    expect(findings.length).toBeGreaterThanOrEqual(6);

    const rawSecrets = [fakeGh, fakeSk, fakeAws, fakeGcp, fakeBearer.replace("Bearer ", ""), fakeEnvSecret];
    const serialized = JSON.stringify(findings);
    for (const raw of rawSecrets) {
      expect(serialized).not.toContain(raw);
    }

    // 确认占位符未误报
    expect(findings.some((f) => f.location.includes("SAFE_VAR"))).toBe(false);
    expect(findings.some((f) => f.location.includes("SAFE_DOLLAR"))).toBe(false);
    expect(findings.some((f) => f.location.includes("SAFE_ANGLE"))).toBe(false);
    expect(findings.some((f) => f.location.includes("SAFE_PREFIX"))).toBe(false);
    expect(findings.every((f) => f.maskedPreview.includes("*"))).toBe(true);
  });

  it("runAudit 与 renderAuditHtmlReport（含实时探测、无外链、XSS 转义）", async () => {
    const xssName = 'xss-<script>alert(1)</script>';
    writeFile(
      path.join(homeDir, ".cursor", "mcp.json"),
      JSON.stringify({
        mcpServers: {
          [xssName]: { command: process.execPath, args: [MOCK_SERVER, "normal"] },
        },
      })
    );

    const auditConfigOnly = await runAudit({
      homeDir,
      cwd: cwdDir,
      platform: "linux",
      env: {},
      clients: ["cursor"],
      probe: false,
    });
    expect(auditConfigOnly.servers[0]?.tokenSource).toBe("config-estimate");
    expect(auditConfigOnly.recommendations.some((r) => r.includes("--probe"))).toBe(true);

    const auditLive = await runAudit({
      homeDir,
      cwd: cwdDir,
      platform: "linux",
      env: {},
      clients: ["cursor"],
      probe: true,
      timeoutMs: 5000,
    });
    expect(auditLive.servers[0]?.tokenSource).toBe("live-probe");
    expect(auditLive.servers[0]?.toolCount).toBe(3);
    expect(["healthy", "moderate", "heavy", "bloated"]).toContain(auditLive.budgetLevel);
    expect(auditLive.topHeavyTools.length).toBeGreaterThan(0);

    const scan = await runScan({
      homeDir,
      cwd: cwdDir,
      platform: "linux",
      env: {},
      clients: ["cursor"],
    });
    const html = renderAuditHtmlReport(auditLive, scan);
    expect(html).toMatch(/<!doctype html>/i);
    // XSS 必须被转义
    expect(html).not.toContain("<script>alert(1)</script>");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    // 不能包含外部 CDN/字体/脚本引用
    expect(html).not.toMatch(/https?:\/\/(?:cdn|fonts\.googleapis|unpkg|jsdelivr)/i);
    expect(html).toContain("analyze_repository_graph");
  });

  it("profile save / list / diff / use（dryRun 零写入，真实切换备份且完整恢复被禁用的服务）", async () => {
    const configPath = path.join(homeDir, ".cursor", "mcp.json");
    writeFile(
      configPath,
      JSON.stringify({
        mcpServers: {
          "srv-a": { command: "node", args: ["a.js"] },
          "srv-b": { command: "node", args: ["b.js"], env: { MODE: "full" } },
          "srv-c": { url: "https://example.com/c" },
        },
      })
    );

    const baseOpts = { homeDir, cwd: cwdDir, platform: "linux" as const, env: {}, stateDir, backupDir };

    // 保存 full 与 minimal 两个 profile
    await saveProfile("full", { ...baseOpts, clients: ["cursor"], description: "全部服务" });
    const listed = await listProfiles(baseOpts);
    expect(listed.profiles?.map((p) => p.name)).toContain("full");

    // 先手动写入 minimal 场景：保留 srv-a 保存 minimal
    writeFile(
      configPath,
      JSON.stringify({
        mcpServers: {
          "srv-a": { command: "node", args: ["a.js"] },
        },
      })
    );
    await saveProfile("minimal", { ...baseOpts, clients: ["cursor"], description: "精简模式" });

    // 恢复 full 配置后测 diff 与 dryRun
    writeFile(
      configPath,
      JSON.stringify({
        mcpServers: {
          "srv-a": { command: "node", args: ["a.js"] },
          "srv-b": { command: "node", args: ["b.js"], env: { MODE: "full" } },
          "srv-c": { url: "https://example.com/c" },
        },
      })
    );

    const diff = await diffProfile("minimal", { ...baseOpts, clients: ["cursor"] });
    expect(diff.action).toBe("diff");
    expect(diff.changes[0]?.disabled).toEqual(expect.arrayContaining(["srv-b", "srv-c"]));

    const beforeDry = fs.readFileSync(configPath, "utf8");
    const dryRes = await useProfile("minimal", { ...baseOpts, clients: ["cursor"], dryRun: true });
    expect(dryRes.dryRun).toBe(true);
    expect(fs.readFileSync(configPath, "utf8")).toBe(beforeDry);

    // 真实切换到 minimal，应生成备份并移除/禁用 srv-b、srv-c
    const switchMin = await useProfile("minimal", { ...baseOpts, clients: ["cursor"], dryRun: false });
    expect(switchMin.dryRun).toBe(false);
    expect(switchMin.changes[0]?.backupPath).toBeTruthy();
    expect(fs.existsSync(switchMin.changes[0]!.backupPath!)).toBe(true);
    const afterMin = discoverClient("cursor", baseOpts);
    expect(afterMin.servers.filter((s) => !s.disabled).map((s) => s.name)).toEqual(["srv-a"]);

    // 再切回 full，应完整恢复 srv-a、srv-b（含 env）、srv-c
    await useProfile("full", { ...baseOpts, clients: ["cursor"], dryRun: false });
    const afterFull = discoverClient("cursor", baseOpts);
    const enabledNames = afterFull.servers.filter((s) => !s.disabled).map((s) => s.name).sort();
    expect(enabledNames).toEqual(["srv-a", "srv-b", "srv-c"]);
    expect(afterFull.servers.find((s) => s.name === "srv-b")?.env?.MODE).toBe("full");
    expect(afterFull.servers.find((s) => s.name === "srv-c")?.url).toBe("https://example.com/c");
  });

  it("runSync 支持 Cursor -> VS Code、Cursor -> Codex 格式转换、dryRun、备份与 includeSkills", async () => {
    const appData = path.join(homeDir, "AppData", "Roaming");
    const env = { APPDATA: appData, XDG_CONFIG_HOME: path.join(homeDir, ".config") };
    const opts = { homeDir, cwd: cwdDir, platform: process.platform, env, backupDir };

    writeFile(
      path.join(homeDir, ".cursor", "mcp.json"),
      JSON.stringify({
        mcpServers: {
          alpha: { command: "node", args: ["alpha.js"], env: { KEY: "val" } },
          beta: { url: "https://example.com/beta" },
        },
      })
    );
    writeFile(
      path.join(homeDir, ".cursor", "skills", "my-skill", "SKILL.md"),
      "---\nname: my-skill\ndescription: synced skill\n---\n"
    );

    const vscodePath = getPrimaryConfigPath("vscode", opts);
    writeFile(vscodePath, JSON.stringify({ inputs: [], servers: {} }));

    // dryRun 零写入
    const drySync = await runSync({
      ...opts,
      from: "cursor",
      to: "vscode",
      dryRun: true,
      includeSkills: true,
    });
    expect(drySync.dryRun).toBe(true);
    expect(drySync.serversSynced).toEqual(expect.arrayContaining(["alpha", "beta"]));
    expect(JSON.parse(fs.readFileSync(vscodePath, "utf8")).servers).toEqual({});

    // 真实同步到 VS Code
    const realVs = await runSync({
      ...opts,
      from: "cursor",
      to: "vscode",
      servers: ["alpha"],
      dryRun: false,
    });
    expect(realVs.backupPath).toBeTruthy();
    expect(fs.existsSync(realVs.backupPath!)).toBe(true);
    expect(realVs.serversSynced).toEqual(["alpha"]);
    expect(realVs.serversSkipped).toEqual(["beta"]);
    const vsRaw = JSON.parse(fs.readFileSync(vscodePath, "utf8")) as { inputs: unknown[]; servers: Record<string, unknown> };
    expect(vsRaw.inputs).toEqual([]);
    expect(Object.keys(vsRaw.servers)).toEqual(["alpha"]);

    // 真实同步到 Codex（含 skill）
    const codexSync = await runSync({
      ...opts,
      from: "cursor",
      to: "codex",
      includeSkills: true,
      dryRun: false,
    });
    expect(codexSync.serversSynced).toEqual(expect.arrayContaining(["alpha", "beta"]));
    expect(codexSync.skillsSynced).toContain("my-skill");
    expect(fs.existsSync(path.join(homeDir, ".codex", "skills", "my-skill", "SKILL.md"))).toBe(true);
    const codexDisc = discoverClient("codex", opts);
    expect(codexDisc.servers.map((s) => s.name)).toEqual(expect.arrayContaining(["alpha", "beta"]));
  });
});
