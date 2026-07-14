/**
 * 经营分析矩阵生成器
 * 按用户给定的「部门(列) × 指标(行)」与公式，确定性计算 2026年1-3月 总额。
 *  - 管报部门: mgmt_dwd_management_report_monthly (dept_analysis)
 *  - 财报部门: mgmt_dwd_financial_statement (company_short_name, 利润表+资产负债表)
 * 检索不到的格留空。
 */
const fs = require('fs');
const mysql = require('mysql2/promise');
const cfg = { host:'192.168.20.73', port:3306, user:'hzl', password:'123456qygl', database:'mgmt_finance' };

// 列顺序（用户给定）
const DEPTS = [
  // 管报部门: lookup = dept_analysis
  { label:'金融事业部',     source:'guanbao', lookup:'金融事业部' },
  { label:'阿里事业部',     source:'guanbao', lookup:'阿里事业部' },
  { label:'内容平台事业部', source:'guanbao', lookup:'内容平台事业部' },
  { label:'本地生活事业部', source:'guanbao', lookup:'本地生活事业部' },
  { label:'京东事业部',     source:'guanbao', lookup:'京东事业部' },
  { label:'知识产权业务部', source:'guanbao', lookup:'知识产权事业部', note:'库内为「知识产权事业部」' },
  { label:'大湾战区',       source:'guanbao', lookup:'大湾战区' },
  { label:'解决方案部',     source:'guanbao', lookup:'解决方案部' },
  { label:'法羽',           source:'guanbao', lookup:'法羽', note:'=保险事业部+诉责险事业部(库内已汇总)' },
  { label:'烁法',           source:'guanbao', lookup:'烁法', note:'=增值业务部(库内已汇总)' },
  { label:'跃迁',           source:'guanbao', lookup:'跃迁' },
  // 财报部门: lookup = company_short_name
  { label:'宝单侠',   source:'caibao', lookup:'宝单侠' },
  { label:'品维',     source:'caibao', lookup:'品维' },
  { label:'亿中达',   source:'caibao', lookup:'亿中达' },
  { label:'星法云',   source:'caibao', lookup:'星法云' },
  { label:'烨律通',   source:'caibao', lookup:'烨律通' },
  { label:'律创数科', source:'caibao', lookup:'律创数科' },
  { label:'百信诚',   source:'caibao', lookup:'百信诚' },
  { label:'贵州律通', source:'caibao', lookup:'贵州律通' },
  { label:'公法',     source:'caibao', lookup:'公法' },
];

// 指标（行）
const METRICS = ['销售额','前五大客户收入占比','毛利率','净利润率','资金周转率','占用资金'];

const num = (v) => (v === null || v === undefined || isNaN(v)) ? null : Number(v);
const fmtMoney = (v) => { if (v===null) return ''; return Math.round(v).toLocaleString('zh-CN'); };
const fmtPct = (v) => { if (v===null) return ''; return (v*100).toFixed(1) + '%'; };
const fmtX = (v) => { if (v===null) return ''; return v.toFixed(2); };

(async () => {
  const c = await mysql.createConnection(cfg);
  const q = async (s, p=[]) => (await c.query(s, p))[0];

  const matrix = {}; // {deptLabel: {metric: valueOrNull}}
  const notes = {};

  for (const d of DEPTS) {
    const row = {};
    if (d.source === 'guanbao') {
      // ---- 管报 ----
      // 关键修正：管报数据含「总额行(is_summary_row=1, customer空)」+「客户明细行(is_summary_row=0, customer有值)」。
      // 销售额/成本 只取总额行，否则会把总额+明细全加起来导致翻倍。
      // 前五大客户只取客户明细行（customer非空），按金额TOP5求和。
      const t = await q(
        `SELECT
           SUM(CASE WHEN level1_subject LIKE '%含税收入%' AND is_summary_row = 1 THEN amount ELSE 0 END) AS sales,
           SUM(CASE WHEN level1_subject LIKE '%律师成本%'   AND is_summary_row = 1 THEN amount ELSE 0 END) AS cost
         FROM mgmt_dwd_management_report_monthly
         WHERE dept_analysis = ? AND report_month >= '2026-01-01' AND report_month <= '2026-03-31'`,
        [d.lookup]);
      const sales = num(t[0]?.sales), cost = num(t[0]?.cost);
      // 前五大客户：仅取 is_summary_row=0 且 customer 非空的明细行（不含总额行本身）
      const cust = await q(
        `SELECT customer_name_norm, SUM(amount) amt
         FROM mgmt_dwd_management_report_monthly
         WHERE dept_analysis = ? AND report_month >= '2026-01-01' AND report_month <= '2026-03-31'
           AND level1_subject LIKE '%含税收入%'
           AND is_summary_row = 0 AND customer_name_norm IS NOT NULL AND customer_name_norm <> ''
         GROUP BY customer_name_norm ORDER BY amt DESC LIMIT 5`,
        [d.lookup]);
      const top5 = cust.reduce((s,r)=>s+Number(r.amt),0);
      row['销售额'] = sales;
      row['前五大客户收入占比'] = (sales && sales>0) ? top5/sales : null;
      row['毛利率'] = (sales && sales>0) ? (sales-cost)/sales : null;
      row['净利润率'] = null;     // 管报无净利润
      row['资金周转率'] = null;   // 管报无应收账款
      row['占用资金'] = null;     // 管报无应收/应付
      if (d.note) notes[d.label] = d.note;
    } else {
      // ---- 财报 ----  严格按 2026年1-3月；无数据则留空（避免与历史年份混用）
      const PERIOD = `report_year = 2026 AND (report_month IS NULL OR MONTH(report_month) BETWEEN 1 AND 3)`;
      const p = await q(
        `SELECT
           SUM(CASE WHEN account_item LIKE '一、营业收入%' THEN amount ELSE 0 END) AS sales,
           SUM(CASE WHEN account_item LIKE '减%营业成本%' THEN amount ELSE 0 END) AS cost,
           SUM(CASE WHEN account_item LIKE '四、净利润%' THEN amount ELSE 0 END) AS netprofit
         FROM mgmt_dwd_financial_statement
         WHERE company_short_name = ? AND statement_type='利润表' AND ${PERIOD}`,
        [d.lookup]);
      const sales = num(p[0]?.sales), cost = num(p[0]?.cost), net = num(p[0]?.netprofit);
      // 资产负债表(期末余额): 同周期 2026年1-3月，取各科目最大额(期末)
      const bsRows = await q(
        `SELECT account_item, MAX(amount) amt
         FROM mgmt_dwd_financial_statement
         WHERE company_short_name = ? AND statement_type='资产负债表' AND ${PERIOD}
           AND account_item IN ('应收账款','应付职工薪酬','应付账款')
         GROUP BY account_item`,
        [d.lookup]);
      const bs = {};
      for (const r of bsRows) bs[r.account_item] = Number(r.amt);
      const rec = ('应收账款' in bs) ? bs['应收账款'] : null;
      const payStaff = ('应付职工薪酬' in bs) ? bs['应付职工薪酬'] : null;
      const pay = ('应付账款' in bs) ? bs['应付账款'] : null;
      row['销售额'] = sales;
      row['前五大客户收入占比'] = null;  // 财报无客户维度
      row['毛利率'] = (sales && sales>0) ? (sales-cost)/sales : null;
      row['净利润率'] = (sales && sales>0 && net!==null) ? net/sales : null;
      row['资金周转率'] = (sales && sales>0 && rec && rec>0) ? sales/rec : null;
      row['占用资金'] = (rec!==null && payStaff!==null && pay!==null) ? rec - payStaff - pay : null;
      // 期次说明
      const months = await q(
        `SELECT DISTINCT MONTH(report_month) m FROM mgmt_dwd_financial_statement
         WHERE company_short_name=? AND report_year=2026 AND statement_type='利润表' AND (report_month IS NULL OR MONTH(report_month) BETWEEN 1 AND 3)`,
        [d.lookup]);
      const ms = months.map(r=>r.m).filter(m=>m).sort((a,b)=>a-b);
      const has2026 = await q(`SELECT 1 FROM mgmt_dwd_financial_statement WHERE company_short_name=? AND report_year=2026 LIMIT 1`,[d.lookup]);
      if (!has2026.length) {
        notes[d.label] = '财报来源（无2026年数据，按"检索不到先空着"留空；仅有历史年度数据）';
      } else {
        notes[d.label] = '财报来源' + (ms.length ? `（利润表覆盖${ms.map(m=>m+'月').join('、')}；资产负债表期末余额取2026）` : '（2026利润表为年度列；资产负债表期末余额取2026）');
      }
    }
    matrix[d.label] = row;
  }
  await c.end();

  // ---- 生成 HTML ----
  const fmtCell = (m, v) => {
    if (v === null || v === undefined || v === '') return '<td class="empty">—</td>';
    if (m === '销售额' || m === '占用资金') return `<td class="num">${fmtMoney(v)}</td>`;
    if (m === '毛利率' || m === '净利润率' || m === '前五大客户收入占比') return `<td class="num">${fmtPct(v)}</td>`;
    if (m === '资金周转率') return `<td class="num">${fmtX(v)}</td>`;
    return `<td class="num">${v}</td>`;
  };
  let html = `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8">
<title>投资企业2026年1-3月经营分析矩阵</title>
<style>
 body{font-family:-apple-system,"Microsoft YaHei",sans-serif;margin:24px;color:#1f2937}
 h1{font-size:20px} .meta{color:#6b7280;font-size:13px;margin-bottom:12px}
 table{border-collapse:collapse;width:100%;font-size:13px}
 th,td{border:1px solid #d1d5db;padding:6px 8px;text-align:right}
 th.rowh,td.rowh{text-align:left;background:#f3f4f6;font-weight:600;white-space:nowrap}
 th.col{background:#eff6ff;position:sticky;top:0}
 td.empty{color:#cbd5e1;text-align:center}
 td.num{text-align:right;font-variant-numeric:tabular-nums}
 .note{color:#9ca3af;font-size:12px;margin-top:14px;line-height:1.7}
</style></head><body>
<h1>投资企业 2026年1-3月 经营分析矩阵</h1>
<div class="meta">单位：元（比率除外）｜管报部门取自管理报表(t_fact)，财报部门取自财务报表(mgmt_dwd_financial_statement)｜检索不到的格留空（—）</div>
<table><thead><tr><th class="rowh">指标 \\ 部门</th>`;
  for (const d of DEPTS) html += `<th class="col">${d.label}</th>`;
  html += `</tr></thead><tbody>`;
  for (const m of METRICS) {
    html += `<tr><td class="rowh">${m}</td>`;
    for (const d of DEPTS) html += fmtCell(m, matrix[d.label][m]);
    html += `</tr>`;
  }
  html += `</tbody></table>`;
  html += `<div class="note"><b>说明：</b><br>`;
  html += `· 销售额：管报=含税收入（仅取总额行 is_summary_row=1，不含客户明细行）；财报=营业收入合计。<br>`;
  html += `· 前五大客户收入占比：仅管报部门可算，取客户明细行(is_summary_row=0)按金额TOP5求和/销售额；财报部门无客户数据，留空。<br>`;
  html += `· 毛利率=(销售额-成本)/销售额；管报成本=律师成本，财报成本=营业成本。<br>`;
  html += `· 净利润率/资金周转率/占用资金：仅财报部门可算（管报无净利润与应收应付科目，留空）。<br>`;
  html += `· 资金周转率=销售额/应收账款期末余额；占用资金=应收账款-应付职工薪酬-应付账款（期末余额，取最新年度最大值）。<br>`;
  html += `· 法羽=保险事业部+诉责险事业部（库内已汇总）；烁法=增值业务部（库内已汇总）；知识产权业务部对应库内「知识产权事业部」。<br>`;
  const nk = Object.keys(notes);
  if (nk.length) { html += `<br><b>各部门备注：</b><br>` + nk.map(k=>`· ${k}：${notes[k]}`).join('<br>'); }
  html += `</div></body></html>`;
  fs.writeFileSync('analysis_matrix.html', html, 'utf8');

  // ---- 生成 CSV ----
  let csv = '指标,' + DEPTS.map(d=>d.label).join(',') + '\n';
  for (const m of METRICS) {
    const cells = DEPTS.map(d => {
      const v = matrix[d.label][m];
      if (v===null||v===undefined||v==='') return '';
      if (m==='销售额'||m==='占用资金') return String(Math.round(v)); // 原始整数，避免千分位逗号破坏CSV
      if (m==='毛利率'||m==='净利润率'||m==='前五大客户收入占比') return fmtPct(v);
      if (m==='资金周转率') return fmtX(v);
      return v;
    });
    csv += m + ',' + cells.join(',') + '\n';
  }
  fs.writeFileSync('analysis_matrix.csv', '\uFEFF'+csv, 'utf8'); // BOM for Excel

  console.log('✅ 已生成 analysis_matrix.html / analysis_matrix.csv');
  // 控制台预览
  console.log('\n指标\\部门 | ' + DEPTS.map(d=>d.label).join(' | '));
  for (const m of METRICS) {
    console.log(m + ' | ' + DEPTS.map(d => {
      const v = matrix[d.label][m];
      if (v===null||v==='') return '—';
      if (m==='销售额'||m==='占用资金') return fmtMoney(v);
      if (m==='毛利率'||m==='净利润率'||m==='前五大客户收入占比') return fmtPct(v);
      if (m==='资金周转率') return fmtX(v);
      return v;
    }).join(' | '));
  }
})().catch(e=>{ console.error('ERR', e.message); process.exit(1); });
