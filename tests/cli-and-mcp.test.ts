import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");
const CLI_ENTRY = path.join(REPO_ROOT, "dist", "cli.js");
const MOCK_SERVER = path.join(__dirname, "fixtures", "mock-mcp-server.mjs");

function makeTempDir(prefix = "mcp-clinic-e2e-"): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeFile(filePath: string, content: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, "utf8");
}

function runCli(args: string[], homeDir: string, stateDir: string) {
  return spawnSync(process.execPath, [CLI_ENTRY, ...args], {
    encoding: "utf8",
    timeout: 15_000,
    env: {
      ...process.env,
      HOME: homeDir,
      USERPROFILE: homeDir,
      APPDATA: path.join(homeDir, "AppData", "Roaming"),
      XDG_CONFIG_HOME: path.join(homeDir, ".config"),
      NO_COLOR: "1",
      MCP_CLINIC_STATE_DIR: stateDir,
    },
  });
}

describe("CLI 端到端测试", () => {
  let homeDir: string;
  let stateDir: string;

  beforeEach(() => {
    homeDir = makeTempDir("mcp-clinic-cli-home-");
    stateDir = makeTempDir("mcp-clinic-cli-state-");

    writeFile(
      path.join(homeDir, ".cursor", "mcp.json"),
      JSON.stringify({
        mcpServers: {
          mockok: {
            command: process.execPath,
            args: [MOCK_SERVER, "normal"],
          },
        },
      })
    );
  });

  afterEach(() => {
    fs.rmSync(homeDir, { recursive: true, force: true });
    fs.rmSync(stateDir, { recursive: true, force: true });
  });

  it("支持 --help 与 --version", () => {
    const help = runCli(["--help"], homeDir, stateDir);
    expect(help.status).toBe(0);
    expect(help.stdout).toContain("mcp-clinic");
    expect(help.stdout).toContain("scan");
    expect(help.stdout).toContain("doctor");
    expect(help.stdout).toContain("audit");
    expect(help.stdout).toContain("serve");

    const ver = runCli(["--version"], homeDir, stateDir);
    expect(ver.status).toBe(0);
    expect(ver.stdout.trim()).toContain("0.1.0");
  });

  it("支持 scan / doctor / audit --probe --html / profile / sync --dry-run", () => {
    const scanRes = runCli(["scan", "--home", homeDir, "--client", "cursor", "--json"], homeDir, stateDir);
    expect(scanRes.status).toBe(0);
    const scanJson = JSON.parse(scanRes.stdout) as { totalServers: number };
    expect(scanJson.totalServers).toBe(1);

    const doctorRes = runCli(
      ["doctor", "--home", homeDir, "--client", "cursor", "--timeout", "5000", "--json"],
      homeDir,
      stateDir
    );
    expect(doctorRes.status).toBe(0);
    const doctorJson = JSON.parse(doctorRes.stdout) as { summary: { healthy: number } };
    expect(doctorJson.summary.healthy).toBe(1);

    const htmlPath = path.join(stateDir, "report.html");
    const auditRes = runCli(
      ["audit", "--home", homeDir, "--client", "cursor", "--probe", "--html", htmlPath, "--timeout", "5000", "--json"],
      homeDir,
      stateDir
    );
    expect(auditRes.status).toBe(0);
    const auditJson = JSON.parse(auditRes.stdout) as { servers: Array<{ toolCount: number; tokenSource: string }> };
    expect(auditJson.servers[0]?.tokenSource).toBe("live-probe");
    expect(auditJson.servers[0]?.toolCount).toBe(3);
    expect(fs.existsSync(htmlPath)).toBe(true);
    expect(fs.readFileSync(htmlPath, "utf8")).toMatch(/<!doctype html>/i);

    // profile 流程
    const saveRes = runCli(
      ["profile", "save", "work", "--home", homeDir, "--state-dir", stateDir, "--client", "cursor", "--json"],
      homeDir,
      stateDir
    );
    expect(saveRes.status).toBe(0);

    const listRes = runCli(
      ["profile", "list", "--home", homeDir, "--state-dir", stateDir, "--json"],
      homeDir,
      stateDir
    );
    expect(listRes.status).toBe(0);
    const listJson = JSON.parse(listRes.stdout) as { profiles: Array<{ name: string }> };
    expect(listJson.profiles.map((p) => p.name)).toContain("work");

    const useDry = runCli(
      ["profile", "use", "work", "--home", homeDir, "--state-dir", stateDir, "--client", "cursor", "--dry-run", "--json"],
      homeDir,
      stateDir
    );
    expect(useDry.status).toBe(0);
    expect(JSON.parse(useDry.stdout).dryRun).toBe(true);

    // sync --dry-run
    const syncRes = runCli(
      ["sync", "--from", "cursor", "--to", "vscode", "--home", homeDir, "--dry-run", "--json"],
      homeDir,
      stateDir
    );
    expect(syncRes.status).toBe(0);
    const syncJson = JSON.parse(syncRes.stdout) as { dryRun: boolean; serversSynced: string[] };
    expect(syncJson.dryRun).toBe(true);
    expect(syncJson.serversSynced).toContain("mockok");
  });
});

describe("mcp-clinic serve Stdio MCP Server 端到端测试", () => {
  let homeDir: string;
  let stateDir: string;

  beforeEach(() => {
    homeDir = makeTempDir("mcp-clinic-mcp-home-");
    stateDir = makeTempDir("mcp-clinic-mcp-state-");
    writeFile(
      path.join(homeDir, ".cursor", "mcp.json"),
      JSON.stringify({
        mcpServers: {
          demo: { command: process.execPath, args: [MOCK_SERVER, "normal"] },
        },
      })
    );
  });

  afterEach(() => {
    fs.rmSync(homeDir, { recursive: true, force: true });
    fs.rmSync(stateDir, { recursive: true, force: true });
  });

  it("支持 NDJSON JSON-RPC 2.0（initialize / ping / tools/list / scan_agents / switch_profile 默认 dryRun）", async () => {
    const child = spawn(process.execPath, [CLI_ENTRY, "serve"], {
      stdio: ["pipe", "pipe", "pipe"],
      env: {
        ...process.env,
        HOME: homeDir,
        USERPROFILE: homeDir,
        APPDATA: path.join(homeDir, "AppData", "Roaming"),
        XDG_CONFIG_HOME: path.join(homeDir, ".config"),
      },
    });

    const responses = new Map<number, Record<string, unknown>>();
    const waiters = new Map<number, (val: Record<string, unknown>) => void>();
    let lineBuf = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      lineBuf += chunk;
      const lines = lineBuf.split(/\r?\n/);
      lineBuf = lines.pop() ?? "";
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        const msg = JSON.parse(trimmed) as Record<string, unknown>;
        if (typeof msg.id === "number") {
          const waiter = waiters.get(msg.id);
          if (waiter) {
            waiters.delete(msg.id);
            waiter(msg);
          } else {
            responses.set(msg.id, msg);
          }
        }
      }
    });

    const send = (payload: Record<string, unknown>) => {
      child.stdin.write(`${JSON.stringify(payload)}\n`);
    };
    const waitFor = (id: number) =>
      new Promise<Record<string, unknown>>((resolve, reject) => {
        if (responses.has(id)) {
          const val = responses.get(id)!;
          responses.delete(id);
          resolve(val);
          return;
        }
        const timer = setTimeout(() => reject(new Error(`等待响应超时 id=${id}`)), 5000);
        waiters.set(id, (val) => {
          clearTimeout(timer);
          resolve(val);
        });
      });

    try {
      send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "qa", version: "1.0.0" } } });
      const initRes = await waitFor(1);
      expect((initRes.result as { protocolVersion: string }).protocolVersion).toBe("2024-11-05");

      send({ jsonrpc: "2.0", method: "notifications/initialized" });

      send({ jsonrpc: "2.0", id: 2, method: "ping" });
      const pingRes = await waitFor(2);
      expect(pingRes.result).toBeDefined();

      send({ jsonrpc: "2.0", id: 3, method: "tools/list" });
      const listRes = await waitFor(3);
      const toolNames = ((listRes.result as { tools: Array<{ name: string }> }).tools ?? []).map((t) => t.name);
      expect(toolNames).toEqual(
        expect.arrayContaining(["scan_agents", "doctor_mcp", "audit_tokens", "list_profiles", "switch_profile"])
      );

      send({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "scan_agents", arguments: { clients: ["cursor"] } } });
      const scanCall = await waitFor(4);
      const scanText = (scanCall.result as { content: Array<{ text: string }> }).content[0]!.text;
      expect(JSON.parse(scanText).totalServers).toBe(1);

      // 未显式传 dryRun 时应默认 dryRun: true
      send({ jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "switch_profile", arguments: { name: "non-existent" } } });
      const switchCall = await waitFor(5);
      expect(switchCall.result).toBeDefined();
      const switchResult = switchCall.result as { isError?: boolean; content: Array<{ text: string }> };
      // 要么返回明确找不到 profile 的 error，要么 dryRun 字段为 true
      if (!switchResult.isError) {
        expect(JSON.parse(switchResult.content[0]!.text).dryRun).toBe(true);
      } else {
        expect(switchResult.content[0]!.text.length).toBeGreaterThan(0);
      }
    } finally {
      child.kill();
    }
  });

  it("支持 Content-Length JSON-RPC 2.0 帧协议", async () => {
    const child = spawn(process.execPath, [CLI_ENTRY, "serve"], {
      stdio: ["pipe", "pipe", "pipe"],
      env: {
        ...process.env,
        HOME: homeDir,
        USERPROFILE: homeDir,
        APPDATA: path.join(homeDir, "AppData", "Roaming"),
        XDG_CONFIG_HOME: path.join(homeDir, ".config"),
      },
    });

    let buf = Buffer.alloc(0);
    const waiters = new Map<number, (val: Record<string, unknown>) => void>();
    child.stdout.on("data", (chunk: Buffer) => {
      buf = Buffer.concat([buf, chunk]);
      while (true) {
        const end = buf.indexOf("\r\n\r\n");
        if (end === -1) break;
        const header = buf.subarray(0, end).toString("ascii");
        const match = /Content-Length:\s*(\d+)/i.exec(header);
        if (!match) {
          buf = buf.subarray(end + 4);
          continue;
        }
        const len = Number.parseInt(match[1], 10);
        const start = end + 4;
        if (buf.length < start + len) break;
        const body = buf.subarray(start, start + len).toString("utf8");
        buf = buf.subarray(start + len);
        const msg = JSON.parse(body) as Record<string, unknown>;
        if (typeof msg.id === "number" && waiters.has(msg.id)) {
          const w = waiters.get(msg.id)!;
          waiters.delete(msg.id);
          w(msg);
        }
      }
    });

    const sendFrame = (payload: Record<string, unknown>) => {
      const json = JSON.stringify(payload);
      const len = Buffer.byteLength(json, "utf8");
      child.stdin.write(`Content-Length: ${len}\r\n\r\n${json}`);
    };
    const waitFor = (id: number) =>
      new Promise<Record<string, unknown>>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`Content-Length 响应超时 id=${id}`)), 5000);
        waiters.set(id, (val) => {
          clearTimeout(timer);
          resolve(val);
        });
      });

    try {
      sendFrame({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "qa-cl", version: "1.0.0" } } });
      const initRes = await waitFor(1);
      expect((initRes.result as { serverInfo: { name: string } }).serverInfo.name).toBe("mcp-clinic");

      sendFrame({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "scan_agents", arguments: { clients: ["cursor"] } } });
      const scanRes = await waitFor(2);
      const text = (scanRes.result as { content: Array<{ text: string }> }).content[0]!.text;
      expect(JSON.parse(text).totalServers).toBe(1);
    } finally {
      child.kill();
    }
  });
});
