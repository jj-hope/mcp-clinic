import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  CLIENT_IDS,
  discoverAllClients,
  discoverClient,
  getClientConfigSpec,
  getPrimaryConfigPath,
  writeClientServers,
} from "../src/adapters/index.js";
import type { NormalizedMcpServer } from "../src/types.js";
import { backupFile, fileExists, getStateDir, readJsonLoose, writeFileAtomic } from "../src/utils/fs.js";

function writeFile(filePath: string, content: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, "utf8");
}

function makeTempDir(prefix = "mcp-clinic-adapters-"): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

describe("fs 工具与 JSONC 解析", () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = makeTempDir();
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("readJsonLoose 能解析单行注释、块注释和尾随逗号，且不破坏字符串里的 https:// URL", () => {
    const filePath = path.join(tmpDir, "config.jsonc");
    writeFile(
      filePath,
      `{
        // 单行注释包含 // 双斜杠
        "mcpServers": {
          "remote": {
            "url": "https://api.example.com/mcp?a=1#b/*not-comment*/", // 行尾注释
            "headers": {
              "X-Note": "keep // slashes",
            },
          },
          /* 跨行
             块注释 */
          "local": {
            "command": "node",
            "args": ["server.js",],
          },
        },
      }`
    );

    const parsed = readJsonLoose(filePath) as {
      mcpServers: {
        remote: { url: string; headers: { "X-Note": string } };
        local: { command: string; args: string[] };
      };
    };

    expect(parsed.mcpServers.remote.url).toBe("https://api.example.com/mcp?a=1#b/*not-comment*/");
    expect(parsed.mcpServers.remote.headers["X-Note"]).toBe("keep // slashes");
    expect(parsed.mcpServers.local.command).toBe("node");
    expect(parsed.mcpServers.local.args).toEqual(["server.js"]);
  });

  it("writeFileAtomic 与 backupFile 能正确写入并创建备份", () => {
    const target = path.join(tmpDir, "nested", "test.json");
    writeFileAtomic(target, '{"v":1}');
    expect(fileExists(target)).toBe(true);
    expect(fs.readFileSync(target, "utf8")).toBe('{"v":1}');

    const backupRoot = path.join(tmpDir, "backups");
    const backupPath = backupFile(target, backupRoot);
    expect(backupPath).toBeTruthy();
    expect(fs.existsSync(backupPath)).toBe(true);
    expect(fs.readFileSync(backupPath, "utf8")).toBe('{"v":1}');

    const stateDir = getStateDir({ homeDir: tmpDir });
    expect(stateDir).toContain(".mcp-clinic");
  });
});

describe("8 大客户端路径与发现逻辑", () => {
  let homeDir: string;
  let cwdDir: string;

  beforeEach(() => {
    homeDir = makeTempDir("mcp-clinic-home-");
    cwdDir = makeTempDir("mcp-clinic-cwd-");
  });

  afterEach(() => {
    fs.rmSync(homeDir, { recursive: true, force: true });
    fs.rmSync(cwdDir, { recursive: true, force: true });
  });

  it("支持全部 8 个目标客户端并按平台生成正确路径（win32/darwin/linux）", () => {
    expect(CLIENT_IDS).toEqual(
      expect.arrayContaining([
        "claude-desktop",
        "claude-code",
        "cursor",
        "windsurf",
        "vscode",
        "codex",
        "gemini-cli",
        "antigravity",
      ])
    );
    expect(CLIENT_IDS).toHaveLength(8);

    // Windows 路径检查
    const winHome = "C:\\Users\\demo";
    const winEnv = { APPDATA: "C:\\Users\\demo\\AppData\\Roaming" };
    const winDesktop = getClientConfigSpec("claude-desktop", { homeDir: winHome, cwd: "C:\\repo", platform: "win32", env: winEnv });
    const winVscode = getClientConfigSpec("vscode", { homeDir: winHome, cwd: "C:\\repo", platform: "win32", env: winEnv });
    expect(winDesktop.configPaths.some((p) => p.includes("Claude") && p.endsWith("claude_desktop_config.json"))).toBe(true);
    expect(winVscode.configPaths.some((p) => p.includes(path.win32.join("Code", "User", "mcp.json")))).toBe(true);

    // macOS 路径检查
    const macDesktop = getClientConfigSpec("claude-desktop", { homeDir, cwd: cwdDir, platform: "darwin", env: {} });
    const macVscode = getClientConfigSpec("vscode", { homeDir, cwd: cwdDir, platform: "darwin", env: {} });
    expect(macDesktop.configPaths.some((p) => p.includes("Application Support") && p.endsWith("claude_desktop_config.json"))).toBe(true);
    expect(macVscode.configPaths.some((p) => p.includes("Application Support") && p.endsWith("mcp.json"))).toBe(true);

    // Linux 路径检查
    const linuxDesktop = getClientConfigSpec("claude-desktop", { homeDir, cwd: cwdDir, platform: "linux", env: {} });
    const linuxVscode = getClientConfigSpec("vscode", { homeDir, cwd: cwdDir, platform: "linux", env: {} });
    expect(linuxDesktop.configPaths.some((p) => p.includes(".config") && p.endsWith("claude_desktop_config.json"))).toBe(true);
    expect(linuxVscode.configPaths.some((p) => p.includes(".config") && p.endsWith("mcp.json"))).toBe(true);
  });

  it("在合成 home/cwd 目录下发现全部 8 个客户端的服务与 skills", () => {
    const appData = path.join(homeDir, "AppData", "Roaming");
    const env = { APPDATA: appData, XDG_CONFIG_HOME: path.join(homeDir, ".config") };
    const opts = { homeDir, cwd: cwdDir, platform: process.platform, env };

    // 1. claude-desktop
    writeFile(
      getPrimaryConfigPath("claude-desktop", opts),
      JSON.stringify({
        mcpServers: {
          "cd-fs": { command: "node", args: ["fs.js"] },
        },
      })
    );

    // 2. claude-code（全局 + 项目级 + skill）
    writeFile(
      path.join(homeDir, ".claude.json"),
      JSON.stringify({
        mcpServers: {
          "cc-global": { command: "node", args: ["g.js"] },
        },
        otherKey: "keep-me",
      })
    );
    writeFile(
      path.join(cwdDir, ".mcp.json"),
      JSON.stringify({
        mcpServers: {
          "cc-project": { type: "http", url: "https://example.com/cc" },
        },
      })
    );
    writeFile(
      path.join(homeDir, ".claude", "skills", "demo-skill", "SKILL.md"),
      `---\nname: demo-skill\ndescription: A demo skill for testing\n---\n\n# Demo\n`
    );

    // 3. cursor（含 JSONC 注释与 skill）
    writeFile(
      path.join(homeDir, ".cursor", "mcp.json"),
      `{\n  // cursor comment\n  "mcpServers": {\n    "cur-srv": { "url": "https://example.com/cursor", },\n  },\n}`
    );
    writeFile(
      path.join(homeDir, ".cursor", "skills", "cur-skill", "SKILL.md"),
      `---\nname: cur-skill\ndescription: Cursor skill\n---\n`
    );

    // 4. windsurf
    writeFile(
      path.join(homeDir, ".codeium", "windsurf", "mcp_config.json"),
      JSON.stringify({
        mcpServers: {
          "ws-srv": { serverUrl: "https://example.com/ws" },
        },
      })
    );

    // 5. vscode（使用 "servers" 键）
    writeFile(
      getPrimaryConfigPath("vscode", opts),
      JSON.stringify({
        servers: {
          "vs-srv": { command: "node", args: ["vs.js"] },
        },
        inputs: [{ id: "api-key", type: "promptString" }],
      })
    );

    // 6. codex（TOML + skill）
    writeFile(
      path.join(homeDir, ".codex", "config.toml"),
      [
        'model = "gpt-5-codex"',
        "",
        "[mcp_servers.cx-srv]",
        'command = "node"',
        'args = ["cx.js", "--flag"]',
        "enabled = true",
        "",
        "[mcp_servers.cx-srv.env]",
        'DEMO_MODE = "1"',
      ].join("\n")
    );
    writeFile(
      path.join(homeDir, ".codex", "skills", "cx-skill", "SKILL.md"),
      `---\nname: cx-skill\ndescription: Codex skill\n---\n`
    );

    // 7. gemini-cli（含 skill）
    writeFile(
      path.join(homeDir, ".gemini", "settings.json"),
      JSON.stringify({
        theme: "dark",
        mcpServers: {
          "gem-srv": { command: "node", args: ["gem.js"] },
        },
      })
    );
    writeFile(
      path.join(homeDir, ".gemini", "skills", "gem-skill", "SKILL.md"),
      `---\nname: gem-skill\ndescription: Gemini CLI skill\n---\n`
    );

    // 8. antigravity（含 skill）
    writeFile(
      path.join(homeDir, ".gemini", "config", "mcp_config.json"),
      JSON.stringify({
        mcpServers: {
          "ag-srv": { command: "node", args: ["ag.js"], disabled: false },
        },
      })
    );
    writeFile(
      path.join(homeDir, ".gemini", "config", "skills", "ag-skill", "SKILL.md"),
      `---\nname: ag-skill\ndescription: Antigravity skill\n---\n`
    );

    const results = discoverAllClients(opts);
    expect(results).toHaveLength(8);

    for (const item of results) {
      expect(item.detected).toBe(true);
      expect(item.parseErrors).toHaveLength(0);
      expect(item.servers.length).toBeGreaterThanOrEqual(1);
    }

    const byId = new Map(results.map((r) => [r.clientId, r]));
    expect(byId.get("claude-code")?.servers.map((s) => s.name)).toEqual(
      expect.arrayContaining(["cc-global", "cc-project"])
    );
    expect(byId.get("claude-code")?.skills.map((s) => s.name)).toContain("demo-skill");
    expect(byId.get("claude-code")?.skills[0]?.description).toContain("demo skill");
    expect(byId.get("cursor")?.servers[0]?.url).toBe("https://example.com/cursor");
    expect(byId.get("vscode")?.servers[0]?.name).toBe("vs-srv");
    expect(byId.get("codex")?.servers[0]?.name).toBe("cx-srv");
    expect(byId.get("codex")?.servers[0]?.env?.DEMO_MODE).toBe("1");
    expect(byId.get("gemini-cli")?.skills.map((s) => s.name)).toContain("gem-skill");
    expect(byId.get("antigravity")?.skills.map((s) => s.name)).toContain("ag-skill");
  });

  it("VS Code 写入使用 servers 键且保留无关 JSON 键（如 inputs）", () => {
    const appData = path.join(homeDir, "AppData", "Roaming");
    const opts = {
      homeDir,
      cwd: cwdDir,
      platform: process.platform,
      env: { APPDATA: appData, XDG_CONFIG_HOME: path.join(homeDir, ".config") },
    };
    const targetPath = getPrimaryConfigPath("vscode", opts);

    writeFile(
      targetPath,
      JSON.stringify({
        inputs: [{ id: "token", type: "promptString", description: "Token" }],
        customFlag: true,
        servers: {
          old: { command: "node", args: ["old.js"] },
        },
      })
    );

    const servers: NormalizedMcpServer[] = [
      {
        name: "new-stdio",
        clientId: "vscode",
        sourcePath: targetPath,
        transport: "stdio",
        command: "node",
        args: ["new.js"],
        env: { FOO: "bar" },
      },
      {
        name: "new-http",
        clientId: "vscode",
        sourcePath: targetPath,
        transport: "http",
        url: "https://example.com/mcp",
      },
    ];

    writeClientServers("vscode", servers, { ...opts, targetPath });

    const raw = JSON.parse(fs.readFileSync(targetPath, "utf8")) as Record<string, unknown>;
    expect(raw.customFlag).toBe(true);
    expect(raw.inputs).toEqual([{ id: "token", type: "promptString", description: "Token" }]);
    expect(raw.mcpServers).toBeUndefined();
    expect(raw.servers).toBeTruthy();

    const rediscovered = discoverClient("vscode", opts);
    expect(rediscovered.servers.map((s) => s.name)).toEqual(["new-stdio", "new-http"]);
    expect(rediscovered.servers.find((s) => s.name === "new-http")?.url).toBe("https://example.com/mcp");
  });

  it("Codex TOML 往返读写保留无关 section 与注释，且正确处理 .env 子表", () => {
    const opts = { homeDir, cwd: cwdDir, platform: "linux" as const, env: {} };
    const targetPath = path.join(homeDir, ".codex", "config.toml");

    writeFile(
      targetPath,
      [
        "# 全局注释",
        'model = "gpt-5-codex"',
        'approval_policy = "on-request"',
        "",
        "[profiles.fast]",
        'model = "gpt-5-mini"',
        "",
        "[mcp_servers.existing]",
        'command = "node"',
        'args = ["a.js"]',
        "",
        "[mcp_servers.existing.env]",
        'EXISTING_KEY = "hello"',
        "",
        "[features]",
        "web_search = true",
      ].join("\n")
    );

    const updated: NormalizedMcpServer[] = [
      {
        name: "existing",
        clientId: "codex",
        sourcePath: targetPath,
        transport: "stdio",
        command: "node",
        args: ["b.js", "--port=3000"],
        env: { EXISTING_KEY: "world", EXTRA_ENV: "ok" },
      },
      {
        name: "remote-api",
        clientId: "codex",
        sourcePath: targetPath,
        transport: "http",
        url: "https://example.com/codex-mcp",
        disabled: true,
      },
    ];

    writeClientServers("codex", updated, { ...opts, targetPath });

    const text = fs.readFileSync(targetPath, "utf8");
    expect(text).toContain('model = "gpt-5-codex"');
    expect(text).toContain("[profiles.fast]");
    expect(text).toContain("[features]");
    expect(text).toContain("web_search = true");

    const rediscovered = discoverClient("codex", opts);
    expect(rediscovered.parseErrors).toHaveLength(0);
    const existing = rediscovered.servers.find((s) => s.name === "existing");
    const remote = rediscovered.servers.find((s) => s.name === "remote-api");
    expect(existing?.args).toEqual(["b.js", "--port=3000"]);
    expect(existing?.env).toEqual({ EXISTING_KEY: "world", EXTRA_ENV: "ok" });
    expect(remote?.url).toBe("https://example.com/codex-mcp");
    expect(remote?.disabled).toBe(true);
  });

  it("普通 JSON 客户端写入保留非 MCP 顶级字段（如 gemini-cli 的 theme）", () => {
    const opts = { homeDir, cwd: cwdDir, platform: "linux" as const, env: {} };
    const targetPath = path.join(homeDir, ".gemini", "settings.json");

    writeFile(
      targetPath,
      JSON.stringify({
        theme: "solarized",
        security: { auth: { selectedType: "oauth-personal" } },
        mcpServers: {
          old: { command: "node", args: ["old.js"] },
        },
      })
    );

    writeClientServers(
      "gemini-cli",
      [
        {
          name: "alpha",
          clientId: "gemini-cli",
          sourcePath: targetPath,
          transport: "stdio",
          command: "node",
          args: ["alpha.js"],
        },
      ],
      { ...opts, targetPath }
    );

    const parsed = JSON.parse(fs.readFileSync(targetPath, "utf8")) as Record<string, unknown>;
    expect(parsed.theme).toBe("solarized");
    expect(parsed.security).toEqual({ auth: { selectedType: "oauth-personal" } });
    expect(Object.keys((parsed.mcpServers as Record<string, unknown>) ?? {})).toEqual(["alpha"]);
  });
});
