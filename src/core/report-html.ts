import type { AuditReport, ScanReport } from "../types.js";

/**
 * 严格转义 HTML 特殊字符，防止 XSS 注入
 */
function escapeHtml(input: unknown): string {
  return String(input ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * 安全序列化内嵌到 <script> 标签中的 JSON，防止 </script> 逃逸
 */
function safeJsonForScript(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

/**
 * 根据预算、密钥告警与探测错误计算综合健康分（0-100）
 */
function computeHealthScore(audit: AuditReport): number {
  let score = 100;
  if (audit.budgetLevel === "moderate") {
    score -= 10;
  } else if (audit.budgetLevel === "heavy") {
    score -= 22;
  } else if (audit.budgetLevel === "bloated") {
    score -= 38;
  }

  for (const secret of audit.secrets) {
    score -= secret.severity === "high" ? 15 : 6;
  }

  if (audit.doctorSummary) {
    score -= audit.doctorSummary.error * 10;
    score -= audit.doctorSummary.degraded * 4;
  }

  return Math.max(0, Math.min(100, score));
}

/**
 * 生成单文件、完全离线的现代深色交互式 HTML 审计报告
 */
export function renderAuditHtmlReport(audit: AuditReport, scan?: ScanReport): string {
  const score = computeHealthScore(audit);
  const scoreColor =
    score >= 85 ? "#22c55e" : score >= 65 ? "#f59e0b" : "#ef4444";
  const ringCircumference = 2 * Math.PI * 36;
  const ringOffset = ringCircumference * (1 - score / 100);

  const clientIds = Array.from(
    new Set([
      ...audit.servers.map((s) => s.clientId),
      ...audit.secrets.map((f) => f.clientId),
      ...(scan ? scan.clients.filter((c) => c.detected).map((c) => c.clientId) : []),
    ])
  ).sort();

  const clientsDetected = scan ? scan.totalClientsDetected : clientIds.length;
  const maxServerTokens = Math.max(1, ...audit.servers.map((s) => s.estimatedTokens));

  const budgetColorMap: Record<AuditReport["budgetLevel"], string> = {
    healthy: "badge-green",
    moderate: "badge-yellow",
    heavy: "badge-orange",
    bloated: "badge-red",
  };

  const serverCardsHtml = audit.servers
    .map((srv, idx) => {
      const pct = Math.min(100, Math.round((srv.estimatedTokens / maxServerTokens) * 100));
      const sharePct =
        audit.totalEstimatedTokens > 0
          ? ((srv.estimatedTokens / audit.totalEstimatedTokens) * 100).toFixed(1)
          : "0.0";
      const searchBlob = `${srv.serverName} ${srv.clientId} ${srv.tools.map((t) => t.name).join(" ")}`.toLowerCase();
      const toolRows = srv.tools
        .map(
          (tool) => `
            <tr>
              <td class="mono">${escapeHtml(tool.name)}</td>
              <td class="num">${escapeHtml(tool.descriptionLength)}</td>
              <td class="num">${escapeHtml(tool.schemaBytes)} B</td>
              <td class="num strong">${escapeHtml(tool.estimatedTokens.toLocaleString())}</td>
            </tr>`
        )
        .join("");

      const toolsSection =
        srv.tools.length > 0
          ? `<div class="table-wrap">
              <table>
                <thead>
                  <tr><th>Tool</th><th class="num">Desc Chars</th><th class="num">Schema Size</th><th class="num">Est. Tokens</th></tr>
                </thead>
                <tbody>${toolRows}</tbody>
              </table>
            </div>`
          : `<p class="muted small">No live tool schemas collected (source: ${escapeHtml(srv.tokenSource)}). Run <code>mcp-clinic audit --probe</code> for tool-level breakdown.</p>`;

      return `
        <details class="card server-card" data-client="${escapeHtml(srv.clientId)}" data-source="${escapeHtml(srv.tokenSource)}" data-search="${escapeHtml(searchBlob)}"${idx < 3 ? " open" : ""}>
          <summary class="server-summary">
            <div class="server-meta">
              <span class="server-name">${escapeHtml(srv.serverName)}</span>
              <span class="badge badge-slate">${escapeHtml(srv.clientId)}</span>
              <span class="badge ${srv.tokenSource === "live-probe" ? "badge-cyan" : "badge-slate"}">${escapeHtml(srv.tokenSource)}</span>
            </div>
            <div class="server-metrics">
              <span class="muted small">${escapeHtml(srv.toolCount)} tools</span>
              <span class="token-pill">${escapeHtml(srv.estimatedTokens.toLocaleString())} tok (${escapeHtml(sharePct)}%)</span>
            </div>
          </summary>
          <div class="bar-track" aria-label="Token share bar">
            <div class="bar-fill" style="width:${pct}%"></div>
          </div>
          <div class="server-body">${toolsSection}</div>
        </details>`;
    })
    .join("");

  const probeSectionHtml =
    audit.probeResults && audit.probeResults.length > 0
      ? `
      <section class="panel" id="diagnostics-panel">
        <div class="panel-head">
          <h2>Diagnostics &amp; Probe Status</h2>
          ${
            audit.doctorSummary
              ? `<div class="summary-pills">
                  <span class="badge badge-green">${escapeHtml(audit.doctorSummary.healthy)} healthy</span>
                  <span class="badge badge-yellow">${escapeHtml(audit.doctorSummary.degraded)} degraded</span>
                  <span class="badge badge-red">${escapeHtml(audit.doctorSummary.error)} error</span>
                  <span class="badge badge-slate">${escapeHtml(audit.doctorSummary.skipped)} skipped</span>
                </div>`
              : ""
          }
        </div>
        <div class="table-wrap">
          <table>
            <thead>
              <tr><th>Server</th><th>Client</th><th>Status</th><th class="num">Latency</th><th class="num">Tools</th><th>Issues</th></tr>
            </thead>
            <tbody>
              ${audit.probeResults
                .map((res) => {
                  const statusBadge =
                    res.status === "healthy"
                      ? "badge-green"
                      : res.status === "degraded"
                        ? "badge-yellow"
                        : res.status === "error"
                          ? "badge-red"
                          : "badge-slate";
                  const issueText =
                    res.issues.length > 0
                      ? res.issues.map((i) => `[${i.code}] ${i.message}`).join(" | ")
                      : res.error ?? "—";
                  return `
                    <tr class="probe-row" data-client="${escapeHtml(res.server.clientId)}" data-status="${escapeHtml(res.status)}" data-search="${escapeHtml(`${res.server.name} ${res.server.clientId} ${res.status} ${issueText}`.toLowerCase())}">
                      <td class="mono">${escapeHtml(res.server.name)}</td>
                      <td>${escapeHtml(res.server.clientId)}</td>
                      <td><span class="badge ${statusBadge}">${escapeHtml(res.status)}</span></td>
                      <td class="num">${escapeHtml(res.latencyMs)} ms</td>
                      <td class="num">${escapeHtml(res.tools.length)}</td>
                      <td class="small muted">${escapeHtml(issueText)}</td>
                    </tr>`;
                })
                .join("")}
            </tbody>
          </table>
        </div>
      </section>`
      : "";

  const secretsRows =
    audit.secrets.length > 0
      ? audit.secrets
          .map(
            (s) => `
            <tr data-client="${escapeHtml(s.clientId)}">
              <td><span class="badge ${s.severity === "high" ? "badge-red" : "badge-yellow"}">${escapeHtml(s.severity)}</span></td>
              <td class="mono">${escapeHtml(s.ruleId)}</td>
              <td>${escapeHtml(s.clientId)}</td>
              <td class="mono">${escapeHtml(s.serverName)}</td>
              <td class="mono">${escapeHtml(s.location)}</td>
              <td class="mono mask">${escapeHtml(s.maskedPreview)}</td>
              <td class="small muted">${escapeHtml(s.recommendation)}</td>
            </tr>`
          )
          .join("")
      : `<tr><td colspan="7" class="muted empty-cell">No plaintext secret findings detected.</td></tr>`;

  const recItems =
    audit.recommendations.length > 0
      ? audit.recommendations.map((rec) => `<li>${escapeHtml(rec)}</li>`).join("")
      : `<li class="muted">Everything looks healthy. No immediate actions required.</li>`;

  const clientOptionsHtml = clientIds
    .map((id) => `<option value="${escapeHtml(id)}">${escapeHtml(id)}</option>`)
    .join("");

  const metaJson = safeJsonForScript({
    totalEstimatedTokens: audit.totalEstimatedTokens,
    budgetLevel: audit.budgetLevel,
    serverCount: audit.servers.length,
    secretCount: audit.secrets.length,
  });

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>mcp-clinic Audit Report</title>
  <style>
    :root {
      --bg: #0b1020;
      --surface: #121a2f;
      --surface-2: #18233f;
      --border: #263457;
      --text: #e6ecf8;
      --muted: #93a4c7;
      --accent: #38bdf8;
      --green: #22c55e;
      --yellow: #f59e0b;
      --orange: #f97316;
      --red: #ef4444;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
      background: radial-gradient(circle at top right, #162244 0%, var(--bg) 55%);
      color: var(--text);
      line-height: 1.5;
    }
    .container { max-width: 1180px; margin: 0 auto; padding: 28px 20px 56px; }
    .header {
      display: flex; align-items: center; justify-content: space-between; gap: 20px;
      background: linear-gradient(135deg, rgba(24,35,63,0.95), rgba(18,26,47,0.95));
      border: 1px solid var(--border); border-radius: 16px; padding: 22px 26px;
      margin-bottom: 20px;
    }
    .brand { display: flex; flex-direction: column; gap: 4px; }
    .brand h1 { margin: 0; font-size: 24px; letter-spacing: -0.02em; }
    .brand .subtitle { color: var(--muted); font-size: 13px; }
    .score-wrap { display: flex; align-items: center; gap: 12px; }
    .score-ring { width: 88px; height: 88px; flex-shrink: 0; }
    .score-label { font-size: 12px; color: var(--muted); text-transform: uppercase; letter-spacing: 0.06em; }
    .kpi-grid {
      display: grid; grid-template-columns: repeat(auto-fit, minmax(190px, 1fr));
      gap: 14px; margin-bottom: 20px;
    }
    .kpi {
      background: var(--surface); border: 1px solid var(--border); border-radius: 14px;
      padding: 16px 18px;
    }
    .kpi .label { font-size: 12px; color: var(--muted); text-transform: uppercase; letter-spacing: 0.05em; }
    .kpi .value { margin-top: 6px; font-size: 26px; font-weight: 700; letter-spacing: -0.02em; }
    .filters {
      display: flex; flex-wrap: wrap; gap: 10px; margin-bottom: 18px;
      background: var(--surface); border: 1px solid var(--border); border-radius: 12px; padding: 12px;
    }
    .filters input, .filters select {
      background: var(--bg); color: var(--text); border: 1px solid var(--border);
      border-radius: 8px; padding: 8px 12px; font-size: 14px; outline: none;
    }
    .filters input { flex: 1 1 240px; }
    .filters input:focus, .filters select:focus { border-color: var(--accent); }
    .panel {
      background: var(--surface); border: 1px solid var(--border); border-radius: 14px;
      padding: 18px 20px; margin-bottom: 18px;
    }
    .panel-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 10px; margin-bottom: 12px; }
    .panel h2 { margin: 0; font-size: 17px; }
    .summary-pills { display: flex; flex-wrap: wrap; gap: 6px; }
    .server-list { display: flex; flex-direction: column; gap: 12px; }
    .card {
      background: var(--surface-2); border: 1px solid var(--border); border-radius: 12px; overflow: hidden;
    }
    .server-summary {
      list-style: none; cursor: pointer; padding: 14px 16px;
      display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 10px;
    }
    .server-summary::-webkit-details-marker { display: none; }
    .server-meta, .server-metrics { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
    .server-name { font-weight: 600; font-size: 15px; }
    .token-pill { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 13px; color: var(--accent); font-weight: 600; }
    .bar-track { height: 6px; background: rgba(11,16,32,0.8); margin: 0 16px 12px; border-radius: 999px; overflow: hidden; }
    .bar-fill { height: 100%; background: linear-gradient(90deg, #0ea5e9, #6366f1); border-radius: 999px; }
    .server-body { padding: 0 16px 16px; }
    .table-wrap { overflow-x: auto; }
    table { width: 100%; border-collapse: collapse; font-size: 13px; }
    th, td { text-align: left; padding: 9px 10px; border-bottom: 1px solid rgba(38,52,87,0.7); vertical-align: top; }
    th { color: var(--muted); font-weight: 600; font-size: 12px; text-transform: uppercase; letter-spacing: 0.04em; }
    .num { text-align: right; white-space: nowrap; }
    .mono { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12.5px; }
    .strong { font-weight: 700; color: var(--text); }
    .small { font-size: 12.5px; }
    .muted { color: var(--muted); }
    .mask { color: #fca5a5; }
    .empty-cell { text-align: center; padding: 18px; }
    .badge {
      display: inline-block; padding: 2px 9px; border-radius: 999px; font-size: 11.5px;
      font-weight: 600; text-transform: uppercase; letter-spacing: 0.04em;
    }
    .badge-green { background: rgba(34,197,94,0.16); color: #4ade80; border: 1px solid rgba(34,197,94,0.35); }
    .badge-yellow { background: rgba(245,158,11,0.16); color: #fbbf24; border: 1px solid rgba(245,158,11,0.35); }
    .badge-orange { background: rgba(249,115,22,0.16); color: #fb923c; border: 1px solid rgba(249,115,22,0.35); }
    .badge-red { background: rgba(239,68,68,0.16); color: #f87171; border: 1px solid rgba(239,68,68,0.35); }
    .badge-cyan { background: rgba(56,189,248,0.16); color: #7dd3fc; border: 1px solid rgba(56,189,248,0.35); }
    .badge-slate { background: rgba(148,163,184,0.12); color: #cbd5e1; border: 1px solid rgba(148,163,184,0.28); }
    .recs { margin: 0; padding-left: 18px; display: flex; flex-direction: column; gap: 8px; }
    code { background: rgba(11,16,32,0.85); padding: 1px 6px; border-radius: 5px; font-size: 12px; color: #bae6fd; }
    .hidden { display: none !important; }
    @media (max-width: 680px) {
      .header { flex-direction: column; align-items: flex-start; }
      .kpi .value { font-size: 22px; }
    }
  </style>
</head>
<body>
  <div class="container">
    <header class="header">
      <div class="brand">
        <h1>mcp-clinic Audit Report</h1>
        <div class="subtitle">Generated: ${escapeHtml(audit.timestamp)} &middot; Method: ${escapeHtml(audit.estimationMethod)}</div>
      </div>
      <div class="score-wrap">
        <svg class="score-ring" viewBox="0 0 88 88" aria-label="Health score">
          <circle cx="44" cy="44" r="36" fill="none" stroke="#263457" stroke-width="8"></circle>
          <circle cx="44" cy="44" r="36" fill="none" stroke="${scoreColor}" stroke-width="8" stroke-linecap="round"
            stroke-dasharray="${ringCircumference.toFixed(2)}" stroke-dashoffset="${ringOffset.toFixed(2)}"
            transform="rotate(-90 44 44)"></circle>
          <text x="44" y="49" text-anchor="middle" fill="#e6ecf8" font-size="22" font-weight="700">${score}</text>
        </svg>
        <div>
          <div class="score-label">Health Score</div>
          <div><span class="badge ${budgetColorMap[audit.budgetLevel]}">${escapeHtml(audit.budgetLevel)}</span></div>
        </div>
      </div>
    </header>

    <section class="kpi-grid">
      <div class="kpi">
        <div class="label">Total Tokens</div>
        <div class="value">${escapeHtml(audit.totalEstimatedTokens.toLocaleString())}</div>
      </div>
      <div class="kpi">
        <div class="label">Budget Level</div>
        <div class="value"><span class="badge ${budgetColorMap[audit.budgetLevel]}">${escapeHtml(audit.budgetLevel)}</span></div>
      </div>
      <div class="kpi">
        <div class="label">Servers Audited</div>
        <div class="value">${escapeHtml(audit.servers.length)}</div>
      </div>
      <div class="kpi">
        <div class="label">Secret Findings</div>
        <div class="value" style="color:${audit.secrets.length > 0 ? "var(--red)" : "var(--green)"}">${escapeHtml(audit.secrets.length)}</div>
      </div>
      <div class="kpi">
        <div class="label">Clients Detected</div>
        <div class="value">${escapeHtml(clientsDetected)}</div>
      </div>
    </section>

    <div class="filters">
      <input id="filter-search" type="search" placeholder="Search server, client, tool, or diagnostic..." />
      <select id="filter-client">
        <option value="">All Clients</option>
        ${clientOptionsHtml}
      </select>
      <select id="filter-source">
        <option value="">All Sources</option>
        <option value="live-probe">live-probe</option>
        <option value="config-estimate">config-estimate</option>
      </select>
      <select id="filter-status">
        <option value="">All Probe Statuses</option>
        <option value="healthy">healthy</option>
        <option value="degraded">degraded</option>
        <option value="error">error</option>
        <option value="skipped">skipped</option>
      </select>
    </div>

    <section class="panel">
      <div class="panel-head">
        <h2>Server Token Breakdown</h2>
        <span class="muted small" id="visible-count">${escapeHtml(audit.servers.length)} shown</span>
      </div>
      <div class="server-list" id="server-list">
        ${serverCardsHtml || '<p class="muted">No MCP servers found.</p>'}
      </div>
    </section>

    ${probeSectionHtml}

    <section class="panel">
      <div class="panel-head">
        <h2>Secret Findings (Masked)</h2>
        <span class="badge ${audit.secrets.length > 0 ? "badge-red" : "badge-green"}">${escapeHtml(audit.secrets.length)} findings</span>
      </div>
      <div class="table-wrap">
        <table>
          <thead>
            <tr><th>Severity</th><th>Rule</th><th>Client</th><th>Server</th><th>Location</th><th>Masked Preview</th><th>Recommendation</th></tr>
          </thead>
          <tbody>${secretsRows}</tbody>
        </table>
      </div>
    </section>

    <section class="panel">
      <div class="panel-head"><h2>Recommendations</h2></div>
      <ul class="recs">${recItems}</ul>
    </section>
  </div>

  <script>
    (function () {
      const reportMeta = ${metaJson};
      void reportMeta;
      const searchEl = document.getElementById("filter-search");
      const clientEl = document.getElementById("filter-client");
      const sourceEl = document.getElementById("filter-source");
      const statusEl = document.getElementById("filter-status");
      const countEl = document.getElementById("visible-count");
      const cards = Array.from(document.querySelectorAll(".server-card"));
      const probeRows = Array.from(document.querySelectorAll(".probe-row"));

      function applyFilters() {
        const q = (searchEl.value || "").trim().toLowerCase();
        const client = clientEl.value;
        const source = sourceEl.value;
        const status = statusEl.value;

        let shown = 0;
        for (const card of cards) {
          const matchQ = !q || (card.dataset.search || "").includes(q);
          const matchClient = !client || card.dataset.client === client;
          const matchSource = !source || card.dataset.source === source;
          const visible = matchQ && matchClient && matchSource;
          card.classList.toggle("hidden", !visible);
          if (visible) shown += 1;
        }
        if (countEl) {
          countEl.textContent = shown + " shown";
        }

        for (const row of probeRows) {
          const matchQ = !q || (row.dataset.search || "").includes(q);
          const matchClient = !client || row.dataset.client === client;
          const matchStatus = !status || row.dataset.status === status;
          row.classList.toggle("hidden", !(matchQ && matchClient && matchStatus));
        }
      }

      searchEl.addEventListener("input", applyFilters);
      clientEl.addEventListener("change", applyFilters);
      sourceEl.addEventListener("change", applyFilters);
      statusEl.addEventListener("change", applyFilters);
    })();
  </script>
</body>
</html>`;
}
