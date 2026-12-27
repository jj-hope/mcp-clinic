/**
 * 零依赖 ANSI 终端样式与排版工具模块
 * 自动尊重 --no-color、NO_COLOR、FORCE_COLOR 以及 TTY 状态
 */

export type ColorFn = (text: string) => string;

export interface StylerOptions {
  /** 显式禁用颜色输出 */
  noColor?: boolean;
  /** 目标输出流，默认 process.stdout */
  stream?: NodeJS.WriteStream;
  /** 环境变量来源，默认 process.env */
  env?: NodeJS.ProcessEnv;
}

export interface Styler {
  readonly enabled: boolean;
  bold: ColorFn;
  dim: ColorFn;
  italic: ColorFn;
  underline: ColorFn;
  red: ColorFn;
  green: ColorFn;
  yellow: ColorFn;
  blue: ColorFn;
  magenta: ColorFn;
  cyan: ColorFn;
  gray: ColorFn;
  white: ColorFn;
  bgRed: ColorFn;
  bgGreen: ColorFn;
  bgYellow: ColorFn;
  bgBlue: ColorFn;
  bgCyan: ColorFn;
}

export interface TableOptions {
  /** 各列对齐方式 */
  align?: Array<"left" | "right">;
  /** 单列最大显示宽度 */
  maxColWidth?: number;
  /** 列间距，默认 2 个空格 */
  gap?: number;
}

const ANSI_ESCAPE_RE = /\u001b\[[0-9;]*m/g;

/** 去除字符串中的 ANSI 转义序列 */
export function stripAnsi(text: string): string {
  return text.replace(ANSI_ESCAPE_RE, "");
}

/** 判断码点是否为终端双宽字符（CJK、全角标点等） */
function isWideCodePoint(cp: number): boolean {
  return (
    cp >= 0x1100 &&
    (cp <= 0x115f ||
      cp === 0x2329 ||
      cp === 0x232a ||
      (cp >= 0x2e80 && cp <= 0x3247 && cp !== 0x303f) ||
      (cp >= 0x3250 && cp <= 0x4dbf) ||
      (cp >= 0x4e00 && cp <= 0xa4c6) ||
      (cp >= 0xa960 && cp <= 0xa97c) ||
      (cp >= 0xac00 && cp <= 0xd7a3) ||
      (cp >= 0xf900 && cp <= 0xfaff) ||
      (cp >= 0xfe10 && cp <= 0xfe19) ||
      (cp >= 0xfe30 && cp <= 0xfe6b) ||
      (cp >= 0xff01 && cp <= 0xff60) ||
      (cp >= 0xffe0 && cp <= 0xffe6) ||
      (cp >= 0x20000 && cp <= 0x2fffd) ||
      (cp >= 0x30000 && cp <= 0x3fffd))
  );
}

/** 计算字符串在终端中的显示宽度（忽略 ANSI 码，双宽字符计 2） */
export function displayWidth(text: string): number {
  const plain = stripAnsi(text);
  let width = 0;
  for (const ch of plain) {
    const cp = ch.codePointAt(0);
    if (cp === undefined || cp < 0x20 || cp === 0x7f) {
      continue;
    }
    width += isWideCodePoint(cp) ? 2 : 1;
  }
  return width;
}

/** 将超长纯文本截断到指定终端宽度 */
export function truncateText(text: string, maxWidth: number): string {
  if (maxWidth <= 0) return "";
  if (displayWidth(text) <= maxWidth) return text;
  const plain = stripAnsi(text);
  const ellipsis = "…";
  const target = Math.max(0, maxWidth - 1);
  let current = 0;
  let result = "";
  for (const ch of plain) {
    const cp = ch.codePointAt(0);
    if (cp === undefined) continue;
    const chWidth = cp < 0x20 || cp === 0x7f ? 0 : isWideCodePoint(cp) ? 2 : 1;
    if (current + chWidth > target) break;
    result += ch;
    current += chWidth;
  }
  return result + ellipsis;
}

/** 右侧补空格对齐到指定显示宽度 */
export function padRight(text: string, width: number): string {
  const diff = width - displayWidth(text);
  return diff > 0 ? text + " ".repeat(diff) : text;
}

/** 左侧补空格对齐到指定显示宽度 */
export function padLeft(text: string, width: number): string {
  const diff = width - displayWidth(text);
  return diff > 0 ? " ".repeat(diff) + text : text;
}

/** 检测是否应该启用 ANSI 颜色 */
export function shouldUseColor(options: StylerOptions = {}): boolean {
  if (options.noColor) return false;
  const env = options.env ?? process.env;
  if (env.NO_COLOR !== undefined && env.NO_COLOR !== "") return false;
  if (env.FORCE_COLOR === "0") return false;
  if (env.FORCE_COLOR !== undefined && env.FORCE_COLOR !== "") return true;
  if (env.TERM === "dumb") return false;
  const stream = options.stream ?? process.stdout;
  return Boolean(stream?.isTTY);
}

function wrap(enabled: boolean, open: string, close: string): ColorFn {
  if (!enabled) return (text: string) => text;
  return (text: string) => `\u001b[${open}m${text}\u001b[${close}m`;
}

/** 创建终端样式器实例 */
export function createStyler(options: StylerOptions = {}): Styler {
  const enabled = shouldUseColor(options);
  return {
    enabled,
    bold: wrap(enabled, "1", "22"),
    dim: wrap(enabled, "2", "22"),
    italic: wrap(enabled, "3", "23"),
    underline: wrap(enabled, "4", "24"),
    red: wrap(enabled, "31", "39"),
    green: wrap(enabled, "32", "39"),
    yellow: wrap(enabled, "33", "39"),
    blue: wrap(enabled, "34", "39"),
    magenta: wrap(enabled, "35", "39"),
    cyan: wrap(enabled, "36", "39"),
    gray: wrap(enabled, "90", "39"),
    white: wrap(enabled, "37", "39"),
    bgRed: wrap(enabled, "41;37", "49;39"),
    bgGreen: wrap(enabled, "42;30", "49;39"),
    bgYellow: wrap(enabled, "43;30", "49;39"),
    bgBlue: wrap(enabled, "44;37", "49;39"),
    bgCyan: wrap(enabled, "46;30", "49;39"),
  };
}

/** 渲染状态徽章（自动大写并配色） */
export function formatBadge(status: string, styler: Styler): string {
  const upper = status.toUpperCase();
  const label = ` ${upper} `;
  switch (upper) {
    case "HEALTHY":
    case "OK":
    case "PASS":
    case "SYNCED":
      return styler.enabled ? styler.bold(styler.bgGreen(label)) : `[${upper}]`;
    case "DEGRADED":
    case "MODERATE":
    case "WARN":
    case "MEDIUM":
    case "DRIFT":
      return styler.enabled ? styler.bold(styler.bgYellow(label)) : `[${upper}]`;
    case "ERROR":
    case "HIGH":
    case "BLOATED":
    case "FAIL":
      return styler.enabled ? styler.bold(styler.bgRed(label)) : `[${upper}]`;
    case "HEAVY":
      return styler.enabled ? styler.bold(styler.bgYellow(label)) : `[${upper}]`;
    case "SKIPPED":
    case "INFO":
    case "DRY-RUN":
      return styler.enabled ? styler.bold(styler.bgCyan(label)) : `[${upper}]`;
    default:
      return styler.enabled ? styler.bold(styler.bgBlue(label)) : `[${upper}]`;
  }
}

/** 渲染横向 Unicode 进度条 */
export function renderBar(
  ratio: number,
  width = 20,
  styler: Styler = createStyler({ noColor: true }),
  fillColor?: ColorFn,
): string {
  const clamped = Number.isFinite(ratio) ? Math.max(0, Math.min(1, ratio)) : 0;
  const filledCount = Math.round(clamped * width);
  const emptyCount = Math.max(0, width - filledCount);
  const filledStr = "█".repeat(filledCount);
  const emptyStr = "░".repeat(emptyCount);
  const paint = fillColor ?? styler.cyan;
  return `${paint(filledStr)}${styler.dim(emptyStr)}`;
}

/** 渲染对齐整齐的无边框终端表格 */
export function renderTable(
  headers: string[],
  rows: string[][],
  styler: Styler,
  options: TableOptions = {},
): string {
  const gapStr = " ".repeat(options.gap ?? 2);
  const maxColWidth = options.maxColWidth;
  const colCount = headers.length;

  const processedHeaders = headers.map((h) =>
    maxColWidth ? truncateText(h, maxColWidth) : h,
  );
  const processedRows = rows.map((row) =>
    Array.from({ length: colCount }, (_, i) => {
      const cell = row[i] ?? "";
      return maxColWidth && displayWidth(cell) > maxColWidth
        ? truncateText(cell, maxColWidth)
        : cell;
    }),
  );

  const colWidths = processedHeaders.map((h, i) => {
    let max = displayWidth(h);
    for (const row of processedRows) {
      const w = displayWidth(row[i] ?? "");
      if (w > max) max = w;
    }
    return max;
  });

  const formatCell = (text: string, colIdx: number): string => {
    const align = options.align?.[colIdx] ?? "left";
    return align === "right"
      ? padLeft(text, colWidths[colIdx])
      : padRight(text, colWidths[colIdx]);
  };

  const lines: string[] = [];
  const headerLine = processedHeaders
    .map((h, i) => styler.bold(styler.dim(formatCell(h, i))))
    .join(gapStr);
  const separatorLine = colWidths
    .map((w) => styler.dim("─".repeat(w)))
    .join(gapStr);

  lines.push(headerLine);
  lines.push(separatorLine);

  for (const row of processedRows) {
    lines.push(row.map((cell, i) => formatCell(cell, i)).join(gapStr));
  }

  return lines.join("\n");
}
