/**
 * 零依赖 TOML 子集解析器与写入器，专用于读写 Codex CLI `config.toml` 的 `[mcp_servers.<name>]` 配置。
 */

export type TomlValue =
  | string
  | number
  | boolean
  | TomlValue[]
  | { [key: string]: TomlValue };

export type TomlTable = { [key: string]: TomlValue };

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function unescapeBasicString(raw: string): string {
  let out = "";
  let i = 0;
  while (i < raw.length) {
    const ch = raw[i];
    if (ch !== "\\" || i + 1 >= raw.length) {
      out += ch;
      i += 1;
      continue;
    }
    const next = raw[i + 1];
    switch (next) {
      case "b":
        out += "\b";
        i += 2;
        break;
      case "t":
        out += "\t";
        i += 2;
        break;
      case "n":
        out += "\n";
        i += 2;
        break;
      case "f":
        out += "\f";
        i += 2;
        break;
      case "r":
        out += "\r";
        i += 2;
        break;
      case "\"":
        out += "\"";
        i += 2;
        break;
      case "\\":
        out += "\\";
        i += 2;
        break;
      case "u": {
        const hex = raw.slice(i + 2, i + 6);
        if (/^[0-9a-fA-F]{4}$/.test(hex)) {
          out += String.fromCharCode(parseInt(hex, 16));
          i += 6;
        } else {
          out += "\\u";
          i += 2;
        }
        break;
      }
      case "U": {
        const hex = raw.slice(i + 2, i + 10);
        if (/^[0-9a-fA-F]{8}$/.test(hex)) {
          out += String.fromCodePoint(parseInt(hex, 16));
          i += 10;
        } else {
          out += "\\U";
          i += 2;
        }
        break;
      }
      default:
        out += next;
        i += 2;
        break;
    }
  }
  return out;
}

/**
 * 在不破坏字符串内容的前提下移除行尾 `#` 注释
 */
function stripInlineComment(line: string): string {
  let inBasic = false;
  let inLiteral = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (inBasic) {
      if (ch === "\\") {
        i += 1;
        continue;
      }
      if (ch === "\"") {
        inBasic = false;
      }
    } else if (inLiteral) {
      if (ch === "'") {
        inLiteral = false;
      }
    } else {
      if (ch === "\"") {
        inBasic = true;
      } else if (ch === "'") {
        inLiteral = true;
      } else if (ch === "#") {
        return line.slice(0, i);
      }
    }
  }
  return line;
}

/**
 * 解析点分键路径，例如 `mcp_servers."my-server".env` -> `["mcp_servers", "my-server", "env"]`
 */
function parseKeyPath(input: string): string[] {
  const keys: string[] = [];
  let i = 0;
  const len = input.length;

  const skipWs = () => {
    while (i < len && /\s/.test(input[i])) i += 1;
  };

  while (i < len) {
    skipWs();
    if (i >= len) break;

    const ch = input[i];
    if (ch === "\"") {
      i += 1;
      let buf = "";
      while (i < len) {
        if (input[i] === "\\" && i + 1 < len) {
          buf += input[i] + input[i + 1];
          i += 2;
          continue;
        }
        if (input[i] === "\"") {
          i += 1;
          break;
        }
        buf += input[i];
        i += 1;
      }
      keys.push(unescapeBasicString(buf));
    } else if (ch === "'") {
      i += 1;
      let buf = "";
      while (i < len && input[i] !== "'") {
        buf += input[i];
        i += 1;
      }
      if (input[i] === "'") i += 1;
      keys.push(buf);
    } else {
      let buf = "";
      while (i < len && input[i] !== "." && !/\s/.test(input[i])) {
        buf += input[i];
        i += 1;
      }
      if (buf.length === 0) {
        throw new Error(`Invalid TOML key near: ${input.slice(i)}`);
      }
      keys.push(buf);
    }

    skipWs();
    if (i < len) {
      if (input[i] === ".") {
        i += 1;
      } else {
        throw new Error(`Unexpected character '${input[i]}' in TOML key: ${input}`);
      }
    }
  }

  return keys;
}

/**
 * 找到顶层 `=` 的下标（跳过引号内的 `=`）
 */
function findAssignmentIndex(line: string): number {
  let inBasic = false;
  let inLiteral = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (inBasic) {
      if (ch === "\\") {
        i += 1;
        continue;
      }
      if (ch === "\"") inBasic = false;
    } else if (inLiteral) {
      if (ch === "'") inLiteral = false;
    } else {
      if (ch === "\"") inBasic = true;
      else if (ch === "'") inLiteral = true;
      else if (ch === "=") return i;
    }
  }
  return -1;
}

/**
 * 统计多行数组/内联表的括弧平衡变化（忽略字符串和注释）
 */
function isValueBalanced(expr: string): boolean {
  let bracketDepth = 0;
  let braceDepth = 0;
  let inBasic = false;
  let inLiteral = false;
  let inComment = false;

  for (let i = 0; i < expr.length; i += 1) {
    const ch = expr[i];
    if (inComment) {
      if (ch === "\n") inComment = false;
      continue;
    }
    if (inBasic) {
      if (ch === "\\") {
        i += 1;
        continue;
      }
      if (ch === "\"") inBasic = false;
      continue;
    }
    if (inLiteral) {
      if (ch === "'") inLiteral = false;
      continue;
    }
    if (ch === "#") {
      inComment = true;
    } else if (ch === "\"") {
      inBasic = true;
    } else if (ch === "'") {
      inLiteral = true;
    } else if (ch === "[") {
      bracketDepth += 1;
    } else if (ch === "]") {
      bracketDepth -= 1;
    } else if (ch === "{") {
      braceDepth += 1;
    } else if (ch === "}") {
      braceDepth -= 1;
    }
  }

  return bracketDepth <= 0 && braceDepth <= 0;
}

class ValueParser {
  private pos = 0;
  constructor(private readonly input: string) {}

  parse(): TomlValue {
    this.skipWsAndComments();
    const val = this.parseValue();
    this.skipWsAndComments();
    return val;
  }

  private skipWsAndComments(): void {
    while (this.pos < this.input.length) {
      const ch = this.input[this.pos];
      if (/\s/.test(ch)) {
        this.pos += 1;
      } else if (ch === "#") {
        while (this.pos < this.input.length && this.input[this.pos] !== "\n") {
          this.pos += 1;
        }
      } else {
        break;
      }
    }
  }

  private parseValue(): TomlValue {
    this.skipWsAndComments();
    if (this.pos >= this.input.length) {
      throw new Error("Unexpected end of TOML value");
    }
    const ch = this.input[this.pos];

    if (ch === "\"") {
      return this.parseBasicString();
    }
    if (ch === "'") {
      return this.parseLiteralString();
    }
    if (ch === "[") {
      return this.parseArray();
    }
    if (ch === "{") {
      return this.parseInlineTable();
    }

    // 解析布尔或数值等字面量
    const start = this.pos;
    while (
      this.pos < this.input.length &&
      !/[\s,\]}#]/.test(this.input[this.pos])
    ) {
      this.pos += 1;
    }
    const token = this.input.slice(start, this.pos);
    if (token === "true") return true;
    if (token === "false") return false;
    if (/^[+-]?\d[\d_]*(\.\d[\d_]*)?([eE][+-]?\d[\d_]*)?$/.test(token)) {
      const normalized = token.replace(/_/g, "");
      const num = Number(normalized);
      if (Number.isFinite(num)) return num;
    }
    return token;
  }

  private parseBasicString(): string {
    // 支持三引号多行基本字符串
    if (this.input.startsWith("\"\"\"", this.pos)) {
      this.pos += 3;
      if (this.input[this.pos] === "\r" && this.input[this.pos + 1] === "\n") {
        this.pos += 2;
      } else if (this.input[this.pos] === "\n") {
        this.pos += 1;
      }
      let raw = "";
      while (this.pos < this.input.length && !this.input.startsWith("\"\"\"", this.pos)) {
        if (this.input[this.pos] === "\\" && this.pos + 1 < this.input.length) {
          raw += this.input[this.pos] + this.input[this.pos + 1];
          this.pos += 2;
          continue;
        }
        raw += this.input[this.pos];
        this.pos += 1;
      }
      if (this.input.startsWith("\"\"\"", this.pos)) this.pos += 3;
      return unescapeBasicString(raw);
    }

    this.pos += 1;
    let raw = "";
    while (this.pos < this.input.length) {
      const ch = this.input[this.pos];
      if (ch === "\\" && this.pos + 1 < this.input.length) {
        raw += ch + this.input[this.pos + 1];
        this.pos += 2;
        continue;
      }
      if (ch === "\"") {
        this.pos += 1;
        break;
      }
      raw += ch;
      this.pos += 1;
    }
    return unescapeBasicString(raw);
  }

  private parseLiteralString(): string {
    // 支持三引号多行字面量字符串
    if (this.input.startsWith("'''", this.pos)) {
      this.pos += 3;
      if (this.input[this.pos] === "\r" && this.input[this.pos + 1] === "\n") {
        this.pos += 2;
      } else if (this.input[this.pos] === "\n") {
        this.pos += 1;
      }
      const end = this.input.indexOf("'''", this.pos);
      if (end === -1) {
        const rest = this.input.slice(this.pos);
        this.pos = this.input.length;
        return rest;
      }
      const content = this.input.slice(this.pos, end);
      this.pos = end + 3;
      return content;
    }

    this.pos += 1;
    let raw = "";
    while (this.pos < this.input.length && this.input[this.pos] !== "'") {
      raw += this.input[this.pos];
      this.pos += 1;
    }
    if (this.input[this.pos] === "'") this.pos += 1;
    return raw;
  }

  private parseArray(): TomlValue[] {
    this.pos += 1; // 跳过 '['
    const items: TomlValue[] = [];
    while (this.pos < this.input.length) {
      this.skipWsAndComments();
      if (this.input[this.pos] === "]") {
        this.pos += 1;
        break;
      }
      items.push(this.parseValue());
      this.skipWsAndComments();
      if (this.input[this.pos] === ",") {
        this.pos += 1;
      } else if (this.input[this.pos] === "]") {
        this.pos += 1;
        break;
      } else {
        break;
      }
    }
    return items;
  }

  private parseInlineTable(): TomlTable {
    this.pos += 1; // 跳过 '{'
    const table: TomlTable = {};
    while (this.pos < this.input.length) {
      this.skipWsAndComments();
      if (this.input[this.pos] === "}") {
        this.pos += 1;
        break;
      }
      const keyStart = this.pos;
      let inBasic = false;
      let inLiteral = false;
      while (this.pos < this.input.length) {
        const ch = this.input[this.pos];
        if (inBasic) {
          if (ch === "\\") {
            this.pos += 2;
            continue;
          }
          if (ch === "\"") inBasic = false;
        } else if (inLiteral) {
          if (ch === "'") inLiteral = false;
        } else {
          if (ch === "\"") inBasic = true;
          else if (ch === "'") inLiteral = true;
          else if (ch === "=") break;
        }
        this.pos += 1;
      }
      const rawKey = this.input.slice(keyStart, this.pos).trim();
      if (this.input[this.pos] === "=") this.pos += 1;
      const keyPath = parseKeyPath(rawKey);
      const val = this.parseValue();
      setNestedValue(table, keyPath, val);

      this.skipWsAndComments();
      if (this.input[this.pos] === ",") {
        this.pos += 1;
      } else if (this.input[this.pos] === "}") {
        this.pos += 1;
        break;
      } else {
        break;
      }
    }
    return table;
  }
}

function ensureNestedTable(root: TomlTable, pathParts: string[]): TomlTable {
  let cursor = root;
  for (const part of pathParts) {
    const existing = cursor[part];
    if (isPlainObject(existing)) {
      cursor = existing as TomlTable;
    } else {
      const next: TomlTable = {};
      cursor[part] = next;
      cursor = next;
    }
  }
  return cursor;
}

function setNestedValue(target: TomlTable, keyPath: string[], value: TomlValue): void {
  if (keyPath.length === 0) return;
  const parent = ensureNestedTable(target, keyPath.slice(0, -1));
  parent[keyPath[keyPath.length - 1]] = value;
}

/**
 * 解析 TOML 文档为嵌套对象（覆盖 Codex CLI `config.toml` 常用语法）
 */
export function parseToml(content: string): TomlTable {
  const withoutBom = content.charCodeAt(0) === 0xfeff ? content.slice(1) : content;
  const lines = withoutBom.split(/\r?\n/);
  const root: TomlTable = {};
  let currentTable: TomlTable = root;

  let i = 0;
  while (i < lines.length) {
    const stripped = stripInlineComment(lines[i]).trim();
    if (!stripped) {
      i += 1;
      continue;
    }

    // 处理表数组头 [[array.of.tables]]
    if (stripped.startsWith("[[") && stripped.endsWith("]]")) {
      const header = stripped.slice(2, -2).trim();
      const parts = parseKeyPath(header);
      if (parts.length > 0) {
        const parent = ensureNestedTable(root, parts.slice(0, -1));
        const leaf = parts[parts.length - 1];
        const nextTable: TomlTable = {};
        if (Array.isArray(parent[leaf])) {
          (parent[leaf] as TomlValue[]).push(nextTable);
        } else {
          parent[leaf] = [nextTable];
        }
        currentTable = nextTable;
      }
      i += 1;
      continue;
    }

    // 处理表头 [table.path]
    if (stripped.startsWith("[") && stripped.endsWith("]")) {
      const header = stripped.slice(1, -1).trim();
      const parts = parseKeyPath(header);
      currentTable = ensureNestedTable(root, parts);
      i += 1;
      continue;
    }

    // 处理键值对 key = value（支持跨多行的数组和内联表）
    const eqIndex = findAssignmentIndex(stripped);
    if (eqIndex !== -1) {
      const rawKey = stripped.slice(0, eqIndex).trim();
      let rawValue = stripped.slice(eqIndex + 1).trim();
      while (!isValueBalanced(rawValue) && i + 1 < lines.length) {
        i += 1;
        rawValue += "\n" + stripInlineComment(lines[i]);
      }
      const keyPath = parseKeyPath(rawKey);
      const parsedValue = new ValueParser(rawValue).parse();
      setNestedValue(currentTable, keyPath, parsedValue);
    }

    i += 1;
  }

  return root;
}

/**
 * 格式化单个 TOML 键（含特殊字符时自动加双引号）
 */
export function formatTomlKey(key: string): string {
  if (/^[A-Za-z0-9_-]+$/.test(key)) {
    return key;
  }
  return formatTomlString(key);
}

/**
 * 格式化 TOML 基本字符串
 */
export function formatTomlString(value: string): string {
  let out = "\"";
  for (const ch of value) {
    switch (ch) {
      case "\\":
        out += "\\\\";
        break;
      case "\"":
        out += "\\\"";
        break;
      case "\b":
        out += "\\b";
        break;
      case "\t":
        out += "\\t";
        break;
      case "\n":
        out += "\\n";
        break;
      case "\f":
        out += "\\f";
        break;
      case "\r":
        out += "\\r";
        break;
      default:
        out += ch;
        break;
    }
  }
  out += "\"";
  return out;
}

/**
 * 将 JS 值序列化为 TOML 行内字面量
 */
export function formatTomlValue(value: TomlValue): string {
  if (typeof value === "string") {
    return formatTomlString(value);
  }
  if (typeof value === "boolean") {
    return value ? "true" : "false";
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new Error(`Unsupported TOML number: ${value}`);
    }
    return String(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => formatTomlValue(item)).join(", ")}]`;
  }
  const entries = Object.entries(value)
    .filter(([, v]) => v !== undefined)
    .map(([k, v]) => `${formatTomlKey(k)} = ${formatTomlValue(v)}`);
  return `{ ${entries.join(", ")} }`;
}

/**
 * 从 Codex CLI `config.toml` 内容中提取 `mcp_servers` 表
 */
export function parseCodexMcpServers(content: string): Record<string, Record<string, unknown>> {
  const parsed = parseToml(content);
  const mcpServers = parsed.mcp_servers;
  if (!isPlainObject(mcpServers)) {
    return {};
  }
  const result: Record<string, Record<string, unknown>> = {};
  for (const [name, value] of Object.entries(mcpServers)) {
    if (isPlainObject(value)) {
      result[name] = value;
    }
  }
  return result;
}

function serializeServerTable(name: string, config: Record<string, unknown>): string[] {
  const lines: string[] = [];
  const serverKey = formatTomlKey(name);
  lines.push(`[mcp_servers.${serverKey}]`);

  // 分离需要输出为子表的对象字段（如 env、http_headers、env_http_headers）
  const subTables: Array<[string, Record<string, unknown>]> = [];
  const preferredOrder = [
    "command",
    "args",
    "url",
    "bearer_token_env_var",
    "enabled",
    "startup_timeout_sec",
    "tool_timeout_sec",
    "required",
  ];
  const emitted = new Set<string>();

  const emitKeyValue = (key: string, val: unknown) => {
    if (val === undefined || val === null) return;
    if (isPlainObject(val)) {
      const nonEmptyEntries = Object.entries(val).filter(([, v]) => v !== undefined && v !== null);
      if (nonEmptyEntries.length > 0) {
        subTables.push([key, Object.fromEntries(nonEmptyEntries)]);
      }
      return;
    }
    lines.push(`${formatTomlKey(key)} = ${formatTomlValue(val as TomlValue)}`);
  };

  for (const key of preferredOrder) {
    if (Object.prototype.hasOwnProperty.call(config, key)) {
      emitKeyValue(key, config[key]);
      emitted.add(key);
    }
  }

  for (const [key, val] of Object.entries(config)) {
    if (emitted.has(key)) continue;
    emitKeyValue(key, val);
  }

  for (const [subKey, subObj] of subTables) {
    lines.push("");
    lines.push(`[mcp_servers.${serverKey}.${formatTomlKey(subKey)}]`);
    for (const [k, v] of Object.entries(subObj)) {
      lines.push(`${formatTomlKey(k)} = ${formatTomlValue(v as TomlValue)}`);
    }
  }

  return lines;
}

/**
 * 更新 Codex CLI `config.toml` 中的 `[mcp_servers.*]` 段落，完整保留其余配置段与注释
 */
export function updateCodexMcpServers(
  originalContent: string,
  servers: Record<string, Record<string, unknown>>
): string {
  const withoutBom =
    originalContent.charCodeAt(0) === 0xfeff ? originalContent.slice(1) : originalContent;
  const lines = withoutBom.length > 0 ? withoutBom.split(/\r?\n/) : [];
  const keptLines: string[] = [];

  let skipSection = false;
  for (const line of lines) {
    const stripped = stripInlineComment(line).trim();
    if (
      (stripped.startsWith("[") && stripped.endsWith("]")) ||
      (stripped.startsWith("[[") && stripped.endsWith("]]"))
    ) {
      const isArrayHeader = stripped.startsWith("[[") && stripped.endsWith("]]");
      const inner = isArrayHeader ? stripped.slice(2, -2).trim() : stripped.slice(1, -1).trim();
      try {
        const parts = parseKeyPath(inner);
        skipSection = parts[0] === "mcp_servers";
      } catch {
        skipSection = false;
      }
      if (!skipSection) {
        keptLines.push(line);
      }
      continue;
    }

    if (!skipSection) {
      keptLines.push(line);
    }
  }

  // 移除末尾多余空行，避免反复更新产生空行堆积
  while (keptLines.length > 0 && keptLines[keptLines.length - 1].trim() === "") {
    keptLines.pop();
  }

  const serverBlocks: string[] = [];
  for (const [name, config] of Object.entries(servers)) {
    serverBlocks.push(serializeServerTable(name, config).join("\n"));
  }

  if (serverBlocks.length === 0) {
    return keptLines.length > 0 ? keptLines.join("\n") + "\n" : "";
  }

  const prefix = keptLines.length > 0 ? keptLines.join("\n") + "\n\n" : "";
  return prefix + serverBlocks.join("\n\n") + "\n";
}
