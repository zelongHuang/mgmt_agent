
let chat;
let input;
let sendBtn;
let isProcessing = false;
let currentConvoId = null;
let chartInstances = {};
window._lastTableData = null;

const LS_KEY = 'fa_conversations';
const CHART_COLORS = ['#3b82f6', '#10b981', '#f59e0b', '#ef4444', '#8b5cf6', '#ec4899', '#06b6d4', '#84cc16'];

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
}

function fmtMoney(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return value ?? '—';
  const abs = Math.abs(num);
  if (abs >= 1e8) return `${(num / 1e8).toFixed(2)}亿`;
  if (abs >= 1e4) return `${(num / 1e4).toFixed(2)}万`;
  return `${num.toFixed(2)}元`;
}

function fmtPct(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return value ?? '—';
  return `${num.toFixed(2)}%`;
}

function toNumber(value) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  const text = String(value).trim();
  if (!text) return null;
  const isYi = text.includes('亿');
  const isWan = text.includes('万');
  const raw = text.replace(/,/g, '').replace(/元/g, '').replace(/%/g, '').replace(/亿/g, '').replace(/万/g, '');
  let num = Number.parseFloat(raw);
  if (!Number.isFinite(num)) return null;
  if (isYi) num *= 1e8;
  if (isWan) num *= 1e4;
  return num;
}

function guessColumnType(label) {
  const text = String(label || '');
  if (/率|占比|percent|pct|ratio|margin/i.test(text)) return 'pct';
  if (/收入|销售额|成本|毛利|毛利润|净利润|费用|资金|资产|负债|金额|总计|合计/i.test(text)) return 'money';
  return 'text';
}

function loadConvos() {
  try { return JSON.parse(localStorage.getItem(LS_KEY) || '[]'); } catch (_) { return []; }
}

function saveConvos(convos) {
  localStorage.setItem(LS_KEY, JSON.stringify(convos));
}

function getConvos() {
  return loadConvos();
}

function welcomeHtml() {
  return '<div class="welcome" id="welcome"><h2>财务智能体已就绪</h2><p style="color:var(--text-secondary);font-size:14px">直接输入问题，系统会通过真实后端生成结果。</p></div>';
}

function newConversation() {
  const convos = getConvos();
  const id = `c_${Date.now()}`;
  convos.unshift({ id, title: '新对话', messages: [], created: Date.now() });
  saveConvos(convos);
  currentConvoId = id;
  renderConvos();
  renderChat([]);
}

function switchConvo(id) {
  const convo = getConvos().find((item) => item.id === id);
  if (!convo) return;
  currentConvoId = id;
  renderConvos();
  renderChat(convo.messages || []);
  closeSidebar();
}

function delConvo(id, event) {
  if (event) event.stopPropagation();
  const next = getConvos().filter((item) => item.id !== id);
  saveConvos(next);
  if (currentConvoId === id) currentConvoId = next[0]?.id || null;
  renderConvos();
  if (currentConvoId) switchConvo(currentConvoId);
  else if (chat) chat.innerHTML = welcomeHtml();
}

function saveMessage(role, content, data = null) {
  const convos = getConvos();
  const index = convos.findIndex((item) => item.id === currentConvoId);
  if (index === -1) return;
  convos[index].messages.push({ role, content, data, timestamp: Date.now() });
  if (role === 'user' && convos[index].title === '新对话') {
    convos[index].title = content.length > 24 ? `${content.slice(0, 24)}…` : content;
  }
  saveConvos(convos);
  renderConvos();
}

function renderConvos(filtered = null) {
  const list = filtered || getConvos();
  const el = document.getElementById('convoList');
  if (!el) return;
  if (!list.length) {
    el.innerHTML = '<div class="sb-empty">还没有对话<br>点击“新建”开始</div>';
    return;
  }
  el.innerHTML = list.map((item) => (
    `<div class="sb-convo${currentConvoId === item.id ? ' active' : ''}" onclick="switchConvo('${item.id}')">` +
    `<span class="sb-convo-title">${esc(item.title || '新对话')}</span>` +
    `<span class="sb-convo-del" onclick="delConvo('${item.id}', event)">×</span>` +
    '</div>'
  )).join('');
}

function searchConversations(keyword) {
  const q = String(keyword || '').trim().toLowerCase();
  if (!q) return renderConvos();
  const filtered = getConvos().filter((item) => {
    const title = String(item.title || '').toLowerCase();
    const body = (item.messages || []).map((m) => String(m.content || '').toLowerCase()).join('\n');
    return title.includes(q) || body.includes(q);
  });
  renderConvos(filtered);
}

function normalizeColumns(columns, rows) {
  if (Array.isArray(columns) && columns.length) {
    return columns.map((col) => ({
      k: col.key || col.k || col.label || col.l,
      l: col.label || col.l || col.key || col.k,
      t: col.type || col.t || guessColumnType(col.label || col.l || col.key || col.k),
    }));
  }
  if (!Array.isArray(rows) || !rows.length) return [];
  return Object.keys(rows[0]).map((key) => ({ k: key, l: key, t: guessColumnType(key) }));
}

function normalizeAskResponse(data) {
  const rows = Array.isArray(data?.rows) ? data.rows : (Array.isArray(data?.table?.rows) ? data.table.rows : []);
  const columns = normalizeColumns(data?.columns || data?.table?.cols, rows);
  const chartType = data?.chart?.type || data?.type || (columns.length ? 'table' : null);
  const needChart = chartType && chartType !== 'table' && data?.display?.needChart !== false;
  const tableData = columns.length ? {
    cols: columns,
    rows,
    type: chartType || 'table',
    needChart,
    fromTable: data?.table_source || data?.source || '',
  } : null;
  const summary = data?.analysis?.summary || data?.analysis?.text || data?.message || '';
  return {
    raw: data,
    content: data?.success === false
      ? `查询失败：${data.error || '未知错误'}`
      : (summary || `${data?.row_count ?? rows.length ?? 0} 条记录${data?.time_ms !== undefined ? ` · ${data.time_ms}ms` : ''}`),
    sql: data?.sql || '',
    tableData,
    insight: summary,
    reportData: data?.report || null,
  };
}

function normalizeStoredMessage(message) {
  if (!message?.data) return { content: message?.content || '', sql: '', tableData: null, insight: '', reportData: null };
  if (message.data.tableData || message.data.raw) return message.data;
  return normalizeAskResponse(message.data);
}

function renderChat(messages) {
  chat.innerHTML = '';
  if (!messages || !messages.length) {
    chat.innerHTML = welcomeHtml();
    return;
  }
  messages.forEach((msg) => {
    if (msg.role === 'user') {
      addMsgDOM('user', msg.content);
    } else {
      const normalized = normalizeStoredMessage(msg);
      addMsgDOM('assistant', normalized.content, normalized.sql, normalized.tableData, normalized.insight, false, normalized.reportData);
    }
  });
  chat.scrollTop = chat.scrollHeight;
}

function renderTable(data) {
  let html = '<div class="data-table-wrap"><table class="data-table"><thead><tr>';
  data.cols.forEach((col) => { html += `<th>${esc(col.l)}</th>`; });
  html += '</tr></thead><tbody>';
  data.rows.forEach((row) => {
    html += '<tr>';
    data.cols.forEach((col) => {
      const value = row[col.k] === null || row[col.k] === undefined || row[col.k] === '' ? '—' : row[col.k];
      const cls = col.t === 'money' || col.t === 'pct' || typeof value === 'number' ? 'num' : '';
      html += `<td class="${cls}">${esc(value)}</td>`;
    });
    html += '</tr>';
  });
  html += '</tbody></table></div>';
  return html;
}

function toggleSql(headerEl) {
  const body = headerEl.nextElementSibling;
  if (!body) return;
  const open = body.style.display === 'block';
  body.style.display = open ? 'none' : 'block';
  const icon = headerEl.querySelector('span:last-child');
  if (icon) icon.textContent = open ? '▶' : '▼';
}

function addMsgDOM(role, content, sql = '', tableData = null, insight = '', allowHtml = false, reportData = null) {
  const welcome = document.querySelector('#chat .welcome');
  if (welcome) welcome.remove();
  const div = document.createElement('div');
  div.className = `message ${role}`;
  const avatar = role === 'user' ? '我' : 'AI';
  let html = '';

  if (role === 'user') {
    html = `<div class="msg-avatar">${avatar}</div><div class="msg-bubble">${esc(content)}</div>`;
  } else {
    html = `<div class="msg-avatar assistant-avatar">${avatar}</div><div class="msg-bubble">`;
    html += `<div>${allowHtml ? content : esc(content)}</div>`;
    if (insight) html += `<div class="insight-box"><strong>说明：</strong>${esc(insight)}</div>`;
    if (sql) {
      html += `<div class="sql-block"><div class="sql-header" onclick="toggleSql(this)"><span>SQL（可展开验证）</span><span>▶</span></div><div class="sql-body" style="display:none">${esc(sql)}<button onclick="copySQL(this)" style="display:block;margin:8px 0 0;padding:4px 10px;border-radius:4px;border:1px solid var(--border);background:var(--surface);color:var(--text-secondary);font-size:11px;cursor:pointer">复制 SQL</button></div></div>`;
    }
    if (tableData && tableData.cols && tableData.cols.length) {
      const needChart = tableData.type && tableData.type !== 'table' && tableData.needChart !== false;
      if (needChart) html += `<div class="chart-wrap" id="chart_${Date.now()}"></div>`;
      html += renderTable(tableData);
      html += `<div class="result-meta"><span style="font-size:11px">数据来源: <code style="background:var(--code-bg);padding:1px 5px;border-radius:3px">${esc(tableData.fromTable || 'unknown')}</code> · ${tableData.rows.length} 行</span>`;
      if (needChart) html += ` <button class="export-btn" onclick="exportChartPNG(this)">PNG</button>`;
      html += ` <button class="export-btn" onclick='exportTableCSV(${JSON.stringify({ cols: tableData.cols, rows: tableData.rows }).replace(/'/g, '&apos;')})'>CSV</button>`;
      if (sql) html += ` <button class="export-btn" onclick="verifySQL(this)">查看 SQL</button>`;
      html += `</div>`;
    }
    if (reportData) html += `<div style="margin-top:8px"><button class="export-btn" onclick="toggleView('report')">查看报表</button></div>`;
    html += `</div>`;
  }

  div.innerHTML = html;
  chat.appendChild(div);
  chat.scrollTop = chat.scrollHeight;

  if (tableData && tableData.type && tableData.type !== 'table' && tableData.needChart !== false) {
    const wrapper = div.querySelector('.chart-wrap');
    if (wrapper) renderChart(wrapper, tableData);
  }
}

function buildChartConfig(data) {
  if (!data || !Array.isArray(data.rows) || !data.rows.length || !Array.isArray(data.cols) || data.cols.length < 2) return null;
  const labelCol = data.cols[0];
  const valueCols = data.cols.slice(1).filter((col) => data.rows.some((row) => toNumber(row[col.k]) !== null));
  if (!valueCols.length) return null;

  const labels = data.rows.map((row) => String(row[labelCol.k] ?? ''));
  const percentSeries = valueCols.filter((col) => col.t === 'pct' || /率|占比|percent|pct|ratio|margin/i.test(col.l || col.k));
  const amountSeries = valueCols.filter((col) => !percentSeries.includes(col));
  const hasPercent = percentSeries.length > 0;

  const datasets = valueCols.map((col, index) => ({
    label: col.l,
    data: data.rows.map((row) => toNumber(row[col.k])),
    backgroundColor: data.type === 'line' ? 'transparent' : `${CHART_COLORS[index % CHART_COLORS.length]}cc`,
    borderColor: CHART_COLORS[index % CHART_COLORS.length],
    borderWidth: data.type === 'line' ? 2.5 : 1.5,
    tension: 0.3,
    pointRadius: data.type === 'line' ? 3 : 0,
    yAxisID: percentSeries.includes(col) ? 'yPct' : 'yAmount',
  }));

  return {
    type: data.type === 'line' ? 'line' : 'bar',
    data: { labels, datasets },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: { position: 'top' },
        tooltip: {
          callbacks: {
            label(ctx) {
              const value = ctx.parsed?.y;
              return `${ctx.dataset.label}: ${ctx.dataset.yAxisID === 'yPct' ? fmtPct(value) : fmtMoney(value)}`;
            },
          },
        },
      },
      scales: {
        yAmount: {
          position: 'left',
          beginAtZero: true,
          display: amountSeries.length > 0,
          ticks: { callback: (v) => fmtMoney(v) },
          title: { display: amountSeries.length > 0, text: '金额' },
        },
        yPct: {
          position: 'right',
          beginAtZero: true,
          display: hasPercent,
          grid: { drawOnChartArea: false },
          ticks: { callback: (v) => fmtPct(v) },
          title: { display: hasPercent, text: '百分比' },
        },
      },
    },
  };
}

function renderChart(wrapper, data) {
  if (!wrapper || !window.Chart) return;
  const config = buildChartConfig(data);
  if (!config) {
    wrapper.remove();
    return;
  }
  const canvas = document.createElement('canvas');
  wrapper.innerHTML = '';
  wrapper.appendChild(canvas);
  const chartId = `chart_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  chartInstances[chartId] = new Chart(canvas.getContext('2d'), config);
}

function copySQL(button) {
  const body = button.closest('.sql-body');
  if (!body) return;
  const text = body.innerText.replace('复制 SQL', '').trim();
  navigator.clipboard.writeText(text).then(() => {
    const original = button.textContent;
    button.textContent = '已复制';
    setTimeout(() => { button.textContent = original; }, 1200);
  }).catch(() => {});
}

function exportChartPNG(button) {
  const canvas = button.closest('.msg-bubble')?.querySelector('.chart-wrap canvas');
  if (!canvas) return;
  const link = document.createElement('a');
  link.href = canvas.toDataURL('image/png');
  link.download = `chart-${Date.now()}.png`;
  link.click();
}

function exportTableCSV(payload) {
  if (!payload || !Array.isArray(payload.cols) || !Array.isArray(payload.rows)) return;
  const header = payload.cols.map((c) => `"${String(c.l || c.k).replace(/"/g, '""')}"`).join(',');
  const rows = payload.rows.map((row) => payload.cols.map((c) => `"${String(row[c.k] ?? '').replace(/"/g, '""')}"`).join(','));
  const blob = new Blob([[header, ...rows].join('\n')], { type: 'text/csv;charset=utf-8;' });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = `table-${Date.now()}.csv`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

function verifySQL(button) {
  const body = button.closest('.msg-bubble')?.querySelector('.sql-body');
  if (body) body.style.display = 'block';
}

function exportPDF() {}
function attachDrillDown() {}
function renderTemplates() {
  const host = document.getElementById('templates');
  if (!host) return;
  const samples = [
    '帮我生成一张表，不需要图，按月份看金融事业部收入成本毛利',
    '法羽 2025年1月到2026年3月 每月净利润趋势',
    '内容平台事业部 近12个月 收入、成本、净利润 对比',
  ];
  host.innerHTML = samples.map((text) => `<button class="tpl-chip" onclick="useTemplate('${esc(text)}')">${esc(text)}</button>`).join('');
}
function setupExcelDrop() {}
function startDashboard() {}
function showOnboarding() {}
function shouldShowOnboarding() { return false; }
function useTemplate(text) {
  if (!input) return;
  input.value = text;
  input.focus();
}

function toggleTheme() { document.documentElement.classList.toggle('dark'); }
function toggleSidebar() { document.getElementById('sidebar')?.classList.toggle('open'); document.getElementById('sbOverlay')?.classList.toggle('show'); }
function closeSidebar() { document.getElementById('sidebar')?.classList.remove('open'); document.getElementById('sbOverlay')?.classList.remove('show'); }

function toggleView(view) {
  ['ratiosView', 'budgetView', 'reportView'].forEach((id) => document.getElementById(id)?.classList.remove('active'));
  const templates = document.getElementById('templates');
  const inputArea = document.querySelector('.input-area');
  if (view === 'chat') {
    if (templates) templates.style.display = '';
    if (inputArea) inputArea.style.display = '';
    return;
  }
  const targetMap = { ratios: 'ratiosView', budget: 'budgetView', report: 'reportView' };
  const target = document.getElementById(targetMap[view] || '');
  if (target) target.classList.add('active');
  if (templates) templates.style.display = 'none';
  if (inputArea) inputArea.style.display = 'none';
}

function refreshRatios() {
  const body = document.getElementById('ratiosBody');
  const select = document.getElementById('ratioCompany');
  if (select && !select.options.length) {
    ['金融事业部', '法羽', '内容平台事业部', '跃迁'].forEach((name) => {
      const opt = document.createElement('option');
      opt.value = name;
      opt.textContent = name;
      select.appendChild(opt);
    });
  }
  if (body) {
    const company = select?.value || '金融事业部';
    const year = document.getElementById('ratioYear')?.value || '2026';
    const period = document.getElementById('ratioPeriod')?.value || 'Q1';
    body.innerHTML = `<div class="report-empty">${company} ${year} ${period} 财务比率视图恢复中。主查询对话已可使用，专项视图我会继续补全。</div>`;
  }
}
function refreshBudget() {
  const body = document.getElementById('budgetBody');
  const summary = document.getElementById('budgetSummary');
  if (summary) summary.innerHTML = '<span>预算偏差视图恢复中</span><span>建议先从主对话区发起查询</span>';
  if (body) body.innerHTML = '<div class="report-empty">预算偏差明细视图恢复中。当前主查询、表格展示、状态提示已优先恢复。</div>';
}
function refreshReport() {
  const body = document.getElementById('reportBody');
  if (body) body.innerHTML = '<div class="report-empty">报表视图恢复中。你可以先在对话区继续发起查询。</div>';
}
function renderReportControls() {}

function showHistory() {
  const panel = document.getElementById('historyPanel');
  const list = document.getElementById('historyList');
  if (panel) panel.style.display = 'flex';
  if (list) {
    const convos = getConvos();
    list.innerHTML = convos.length
      ? convos.map((item) => `<div class="hist-item" onclick="switchConvo('${item.id}');closeHistory()"><div class="q">${esc(item.title)}</div><div class="meta">${new Date(item.created).toLocaleString()}</div></div>`).join('')
      : '暂无历史记录';
  }
}

function closeHistory() { const panel = document.getElementById('historyPanel'); if (panel) panel.style.display = 'none'; }
function showImportDialog() { const panel = document.getElementById('importDialog'); if (panel) panel.style.display = 'flex'; }
function closeImport() { const panel = document.getElementById('importDialog'); if (panel) panel.style.display = 'none'; }
function previewExcel() {}
function doExcelImport() {}

function showAnomalyPanel() {
  const panel = document.getElementById('anomalyPanel');
  if (!panel) return;
  panel.style.display = panel.style.display === 'none' ? 'block' : 'none';
}

function setupDragDrop() {
  const area = document.getElementById('dropZone');
  if (!area) return;
  ['dragenter', 'dragover'].forEach((eventName) => {
    area.addEventListener(eventName, (event) => {
      event.preventDefault();
      area.style.borderColor = 'var(--accent)';
    });
  });
  ['dragleave', 'drop'].forEach((eventName) => {
    area.addEventListener(eventName, (event) => {
      event.preventDefault();
      area.style.borderColor = 'var(--border)';
    });
  });
}

function isPureTransformRequest(question) {
  const q = String(question || '').trim();
  const historyRef = /(上一张|上面|刚才|这个结果|这张表|当前表|刚刚)/;
  const transformVerb = /(转置|行列调换|换过来|反了|横过来|竖过来|横竖切换|调换一下)/;
  if (!historyRef.test(q) || !transformVerb.test(q)) return false;
  const stripped = q.replace(historyRef, '').replace(transformVerb, '');
  const explicitNewQuery = /(金融事业部|法羽|内容平台事业部|跃迁|阿里事业部|京东事业部|知识产权业务部|\d{4}年|\d{4}-\d{1,2}|收入|销售额|成本|毛利|毛利润|净利润|运营成本|管理销售费用|月份|指标)/;
  return !explicitNewQuery.test(stripped);
}

function buildPreviousTablePayload(tableData) {
  if (!tableData || !Array.isArray(tableData.cols) || !Array.isArray(tableData.rows)) return null;
  return { columns: tableData.cols.map((col) => ({ key: col.k, label: col.l, type: col.t })), rows: tableData.rows };
}

async function sendMessage() {
  if (isProcessing) return;
  const question = String(input?.value || '').trim();
  if (!question) return;
  if (!currentConvoId) newConversation();
  addMsgDOM('user', question);
  saveMessage('user', question);
  input.value = '';
  isProcessing = true;
  sendBtn.disabled = true;

  const typing = document.createElement('div');
  typing.className = 'message assistant';
  typing.innerHTML = '<div class="msg-avatar assistant-avatar">AI</div><div class="msg-bubble"><div class="typing"><span></span><span></span><span></span></div></div>';
  chat.appendChild(typing);
  chat.scrollTop = chat.scrollHeight;

  try {
    const previousTable = isPureTransformRequest(question) ? buildPreviousTablePayload(window._lastTableData) : null;
    const response = await fetch('/api/ask', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ question, conversationId: currentConvoId, clarify: false, previousTable }),
    });
    const data = await response.json();
    typing.remove();
    const normalized = normalizeAskResponse(data);
    addMsgDOM('assistant', normalized.content, normalized.sql, normalized.tableData, normalized.insight, false, normalized.reportData);
    saveMessage('assistant', normalized.content, normalized);
    window._lastTableData = normalized.tableData;
  } catch (error) {
    typing.remove();
    const message = `请求失败：${error?.message || '未知错误'}`;
    addMsgDOM('assistant', message);
    saveMessage('assistant', message, { content: message, sql: '', tableData: null, insight: '', reportData: null });
  } finally {
    isProcessing = false;
    sendBtn.disabled = false;
  }
}

function showServerStatus(ok, text, sticky = false) {
  let bar = document.getElementById('serverStatus');
  if (!bar) {
    bar = document.createElement('div');
    bar.id = 'serverStatus';
    bar.style.cssText = 'position:fixed;top:0;left:0;right:0;z-index:99999;padding:8px 16px;text-align:center;font-size:13px;font-family:sans-serif;transition:all 0.3s';
    document.body.prepend(bar);
  }
  bar.textContent = text;
  bar.style.background = ok ? '#d1fae5' : '#fee2e2';
  bar.style.color = ok ? '#065f46' : '#991b1b';
  bar.style.opacity = '1';
  if (!sticky) {
    setTimeout(() => { bar.style.opacity = '0'; setTimeout(() => bar.remove(), 300); }, 3000);
  }
}

async function checkServerHealth() {
  try {
    const res = await fetch('/api/health');
    const data = await res.json();
    const db = data?.db || {};
    const tableCount = db.business_tables ?? 0;
    const totalRows = db.total_rows ?? db.management_reports ?? 0;
    showServerStatus(true, `服务已连接 · ${tableCount} 张业务表 · ${totalRows} 条数据 · ${window.location.origin}`);
  } catch (_) {
    showServerStatus(false, '无法连接服务，请确认访问地址为 http://127.0.0.1:3002', true);
  }
}

if (window.location.protocol === 'file:') {
  document.body.innerHTML = '<div style="display:flex;align-items:center;justify-content:center;min-height:100vh;font-family:sans-serif;text-align:center;background:#f8f9fb;color:#333"><div style="max-width:520px;padding:40px"><h1 style="font-size:24px;margin-bottom:16px">请通过本地服务访问</h1><p style="font-size:16px;color:#666;margin-bottom:18px">不要直接双击 demo.html，请打开：</p><a href="http://127.0.0.1:3002" style="display:inline-block;font-size:22px;font-weight:bold;color:#fff;background:#6366f1;padding:12px 28px;border-radius:10px;text-decoration:none">http://127.0.0.1:3002</a></div></div>';
  throw new Error('stop');
}

document.addEventListener('DOMContentLoaded', async () => {
  chat = document.getElementById('chat');
  input = document.getElementById('questionInput');
  sendBtn = document.getElementById('sendBtn');
  renderTemplates();
  setupDragDrop();
  refreshRatios();
  refreshBudget();
  refreshReport();
  renderConvos();
  const convos = getConvos();
  if (convos.length) switchConvo(convos[0].id);
  else newConversation();
  await checkServerHealth();
});


