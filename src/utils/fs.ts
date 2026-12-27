import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * 展开路径开头的 `~` 为用户主目录
 */
export function expandHome(inputPath: string, homeDir?: string): string {
  const baseHome = homeDir ?? os.homedir();
  if (inputPath === "~") {
    return baseHome;
  }
  if (inputPath.startsWith("~/") || inputPath.startsWith("~\\")) {
    return path.join(baseHome, inputPath.slice(2));
  }
  return inputPath;
}

/**
 * 判断文件或目录是否存在
 */
export function fileExists(filePath: string): boolean {
  try {
    return fs.existsSync(filePath);
  } catch {
    return false;
  }
}

/**
 * 获取 mcp-clinic 本地状态目录（默认 `~/.mcp-clinic`）
 */
export function getStateDir(options?: { homeDir?: string; stateDir?: string }): string {
  if (options?.stateDir) {
    return expandHome(options.stateDir, options.homeDir);
  }
  const baseHome = options?.homeDir ?? os.homedir();
  return path.join(baseHome, ".mcp-clinic");
}

/**
 * 安全移除 JSONC 中的 `//` 与块注释，避免破坏字符串内的 URL（如 `https://...`）
 */
export function stripJsonComments(input: string): string {
  let result = "";
  let inString = false;
  let inLineComment = false;
  let inBlockComment = false;
  let i = 0;

  while (i < input.length) {
    const ch = input[i];
    const next = input[i + 1];

    if (inLineComment) {
      if (ch === "\r" || ch === "\n") {
        inLineComment = false;
        result += ch;
      }
      i += 1;
      continue;
    }

    if (inBlockComment) {
      if (ch === "*" && next === "/") {
        inBlockComment = false;
        i += 2;
        continue;
      }
      if (ch === "\r" || ch === "\n") {
        result += ch;
      }
      i += 1;
      continue;
    }

    if (inString) {
      result += ch;
      if (ch === "\\") {
        if (i + 1 < input.length) {
          result += input[i + 1];
          i += 2;
          continue;
        }
      } else if (ch === "\"") {
        inString = false;
      }
      i += 1;
      continue;
    }

    if (ch === "\"") {
      inString = true;
      result += ch;
      i += 1;
      continue;
    }

    if (ch === "/" && next === "/") {
      inLineComment = true;
      i += 2;
      continue;
    }

    if (ch === "/" && next === "*") {
      inBlockComment = true;
      i += 2;
      continue;
    }

    result += ch;
    i += 1;
  }

  return result;
}

/**
 * 安全移除 JSON 字符串外位于 `}` 或 `]` 之前的尾随逗号
 */
export function stripTrailingCommas(input: string): string {
  let result = "";
  let inString = false;
  let i = 0;

  while (i < input.length) {
    const ch = input[i];

    if (inString) {
      result += ch;
      if (ch === "\\") {
        if (i + 1 < input.length) {
          result += input[i + 1];
          i += 2;
          continue;
        }
      } else if (ch === "\"") {
        inString = false;
      }
      i += 1;
      continue;
    }

    if (ch === "\"") {
      inString = true;
      result += ch;
      i += 1;
      continue;
    }

    if (ch === ",") {
      let j = i + 1;
      while (j < input.length && /\s/.test(input[j])) {
        j += 1;
      }
      if (j < input.length && (input[j] === "}" || input[j] === "]")) {
        // 跳过尾随逗号，保留后续空白以维持行号对齐
        i += 1;
        continue;
      }
    }

    result += ch;
    i += 1;
  }

  return result;
}

/**
 * 解析宽松 JSON（支持 UTF-8 BOM、JSONC 注释与尾随逗号）
 */
export function parseJsonLoose<T = unknown>(content: string): T {
  const withoutBom = content.charCodeAt(0) === 0xfeff ? content.slice(1) : content;
  const cleaned = stripTrailingCommas(stripJsonComments(withoutBom));
  return JSON.parse(cleaned) as T;
}

/**
 * 读取并宽松解析 JSON/JSONC 文件
 */
export function readJsonLoose<T = unknown>(filePath: string): T {
  const raw = fs.readFileSync(filePath, "utf8");
  return parseJsonLoose<T>(raw);
}

/**
 * 原子写入文本文件：先写同目录临时文件，再 rename 覆盖目标文件
 */
export function writeFileAtomic(filePath: string, content: string): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const rand = Math.random().toString(16).slice(2, 10);
  const tmpPath = path.join(dir, `.${path.basename(filePath)}.tmp-${process.pid}-${Date.now()}-${rand}`);
  try {
    fs.writeFileSync(tmpPath, content, "utf8");
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) {
        fs.unlinkSync(tmpPath);
      }
    } catch {
      // 忽略清理临时文件失败
    }
    throw err;
  }
}

function formatBackupTimestamp(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return (
    `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}` +
    `-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
  );
}

/**
 * 备份目标文件到 `<backupRoot>/<YYYYMMDD-HHmmss>/` 目录。
 * 若源文件不存在则返回 `undefined`。
 */
export function backupFile(filePath: string, backupRoot?: string): string | undefined {
  if (!fileExists(filePath)) {
    return undefined;
  }
  const root = backupRoot
    ? expandHome(backupRoot)
    : path.join(os.homedir(), ".mcp-clinic", "backups");
  const stampDir = path.join(root, formatBackupTimestamp(new Date()));
  fs.mkdirSync(stampDir, { recursive: true });

  const baseName = path.basename(filePath);
  let targetPath = path.join(stampDir, baseName);
  let counter = 1;
  while (fs.existsSync(targetPath)) {
    const ext = path.extname(baseName);
    const stem = ext ? baseName.slice(0, -ext.length) : baseName;
    targetPath = path.join(stampDir, `${stem}-${counter}${ext}`);
    counter += 1;
  }

  fs.copyFileSync(filePath, targetPath);
  return targetPath;
}
