/**
 * 语义层 + 脱敏模块（单一可信源，目录驱动 / 支持多表）
 *
 * 设计目标：让大模型在「不直接接触数据库真实结构/真实数据」的前提下完成
 * SQL 生成与结果解读，并支持跨表（JOIN）查询与「字段→表→链接」记忆。
 *
 *  - 表 / 列 一律用代号（t_fact / f_t_fact_amount ...）暴露给 LLM；
 *    服务端在执行前用 restoreSql() 把代号还原成真实名。
 *  - 代号映射、表清单、JOIN 链接全部来自 schema_catalog.json（由 build_catalog.cjs
 *    从数据库 introspection 生成，可随库结构变化重新生成）。
 *  - 查询结果里的敏感实体值（客户名、公司名、科目名、部门名）在送给 LLM 做
 *    解读前，用 desensitizeRows() 替换成稳定 token；返回前端前 restoreAnalysisTokens() 还原。
 *
 * @module lib/semantic-layer
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { getDepartmentCatalog, getMetricCatalog, getSemanticModel } from './financial-knowledge-base.js';

// ---- 载入 schema 目录（记忆：哪些字段在哪个表、如何链接）----
let CATALOG = null;
// 兜底映射（仅当目录缺失时启用，保证服务可启动）
const FALLBACK_TABLE = { t_fact: 'mgmt_dwd_management_report_monthly', t_kpi: 'mgmt_bi_department_kpi_monthly' };
const FALLBACK_COL = { f_t_fact_amount: 'amount', f_t_fact_dept_analysis: 'dept_analysis', f_t_fact_customer_name_norm: 'customer_name_norm', f_t_fact_report_month: 'report_month', f_t_fact_level1_subject: 'level1_subject' };

export const TABLE_MAP = {};
export const COLUMN_MAP = {};
let CODE_TO_REAL = {};
let RESTORE_RE = null;

// 从 JSON 目录对象重建全部映射（可被 refreshCatalog 复用）
function loadCatalogFrom(json) {
  CATALOG = json;
  for (const k of Object.keys(TABLE_MAP)) delete TABLE_MAP[k];
  for (const k of Object.keys(COLUMN_MAP)) delete COLUMN_MAP[k];
  CODE_TO_REAL = {};
  if (CATALOG && Array.isArray(CATALOG.tables)) {
    for (const t of CATALOG.tables) {
      TABLE_MAP[t.code] = t.real;
      CODE_TO_REAL[t.code] = t.real;
      for (const c of t.columns) {
        COLUMN_MAP[c.code] = c.real;
        CODE_TO_REAL[c.code] = c.real;
      }
    }
  } else {
    Object.assign(TABLE_MAP, FALLBACK_TABLE);
    Object.assign(COLUMN_MAP, FALLBACK_COL);
    Object.assign(CODE_TO_REAL, FALLBACK_TABLE, FALLBACK_COL);
  }
  RESTORE_RE = new RegExp(
    '\\b(' + Object.keys(CODE_TO_REAL).sort((a, b) => b.length - a.length).join('|') + ')\\b',
    'g'
  );
}

try {
  loadCatalogFrom(JSON.parse(readFileSync(fileURLToPath(new URL('../schema_catalog.json', import.meta.url)), 'utf8')));
} catch (e) {
  loadCatalogFrom(null);
  console.warn('[semantic-layer] 未找到 schema_catalog.json，使用内置兜底映射（仅 t_fact 等少数表）。');
}

// 真实列名 -> 脱敏 token 前缀（供结果脱敏参考；实际按结果中文别名判断）
const SENSITIVE_REAL_COLUMNS = {
  customer_name_norm: 'CUST', dept_name_norm: 'DEPT', company_short_name: 'CO', account_item: 'ITEM',
  customer_name: 'CUST', department: 'DEPT', company_full_name: 'CO', name: 'CO',
  defendant: 'DEF', plaintiff: 'PLA', case_number: 'CASE', case_code: 'CASE', vehicle_number: 'VEH',
};

// 按列的标签/别名推断 token 前缀
function prefixFor(col) {
  const s = (col && (col.label || col.key)) || '';
  if (/客户|customer/i.test(s)) return 'CUST';
  if (/公司|company/i.test(s)) return 'CO';
  if (/科目|item/i.test(s)) return 'ITEM';
  if (/被告|defendant/i.test(s)) return 'DEF';
  if (/原告|plaintiff/i.test(s)) return 'PLA';
  if (/案号|案件|case/i.test(s)) return 'CASE';
  if (/车牌|vehicle/i.test(s)) return 'VEH';
  if (/部门|投资|dept/i.test(s)) return 'DEPT';
  return 'ENT';
}

export function restoreSql(sql) {
  if (!sql) return sql;
  return sql.replace(RESTORE_RE, m => CODE_TO_REAL[m] || m);
}

// ============================================================
// 2. 业务语义（分析部门 / 指标 / 不支持清单）
// ============================================================
const SEMANTIC_MODEL = getSemanticModel();

function buildSemanticMeasures() {
  const entries = {};
  for (const metric of getMetricCatalog()) {
    entries[metric.metric_name] = {
      code: metric.metric_code,
      aliases: [...metric.aliases],
      expr: metric.formula || null,
      where: metric.source_subjects?.length ? metric.source_subjects.map((subject) => `level1_subject LIKE '%${subject}%'`).join(' OR ') : null,
      table: metric.source_table || null,
      type: metric.type,
      parent_metric: metric.parent_metric || null,
      children_metrics: [...(metric.children_metrics || [])],
    };
  }
  return entries;
}

export const SEMANTIC = {
  businessDepts: getDepartmentCatalog().map((dept) => dept.key),
  measures: buildSemanticMeasures(),
  unsupported: { ...(SEMANTIC_MODEL.unsupported || {}) },
};

// ============================================================
// 3. ?????????? + JOIN ??
// ============================================================
export function getCatalog() { return CATALOG; }

// 关键词 -> 表代号（用于相关表检索）
const KW_GROUPS = [
  { t: ['t_ar', 't_coll', 't_coll_d', 't_ar_tgt', 't_ar_snap'], k: ['应收', '账款', '案号', '案件', '催收', '原告', '被告', '车牌', '开票', '回款明细', '应收快照', '仲裁'] },
  { t: ['t_kpi'], k: ['kpi', 'KPI', '经营状况', '毛利率', '净利率', '投入产出', '部门毛利', '部门净利', '部门收入', '部门成本', '部门费用'] },
  { t: ['t_bs', 't_is', 't_cf', 't_fs', 't_co'], k: ['资产负债', '总资产', '净资产', '资产负债率', '利润表', '现金流', '三大报表', '财报', '财务报表', '公司'] },
  { t: ['t_fs'], k: ['宝单侠', '品维', '亿中达', '星法云', '烨律通', '律创数科', '百信诚', '贵州律通', '公法', '净利润率', '资金周转率', '占用资金'] },
  { t: ['t_chan_m', 't_chan_a'], k: ['渠道'] },
  { t: ['t_hc', 't_person', 't_hc_d', 't_person_d'], k: ['人力', '编制', '人员', '员工', '人数'] },
  { t: ['t_budget'], k: ['预算'] },
  { t: ['t_ab'], k: ['账户余额', '余额'] },
  { t: ['t_ddate'], k: ['年份归属', '按年', '按季', '按月份归属'] },
  { t: ['t_dsubj'], k: ['科目映射', '归一'] },
  { t: ['t_ic'], k: ['内部往来', '2025收入'] },
  { t: ['t_yoy', 't_q'], k: ['同比', '环比', '季度分析'] },
  { t: ['t_bi_sum'], k: ['bi汇总', '管理汇总'] },
];
// 基础词：命中即给 t_fact 一票（管理报表核心维度）
const BASE_TERMS = ['部门', '客户', '科目', '含税收入', '收入', '成本', '律师', '管理报表', '趋势', '月度', '月', '报表', '指标', '占比', '排名', '对比'];

export function selectRelevantTables(question) {
  if (!CATALOG) return (CATALOG ? [] : [{ code: 't_fact', real: 'mgmt_dwd_management_report_monthly', zh: '管理报表明细', role: 'fact', note: '', columns: [] }]);
  const q = (question || '').toLowerCase();
  const scores = {};
  const bump = (code, by) => { scores[code] = (scores[code] || 0) + by; };
  for (const grp of KW_GROUPS) {
    for (const kw of grp.k) {
      if (q.includes(kw.toLowerCase())) grp.t.forEach(c => bump(c, kw.length >= 2 ? 2 : 1));
    }
  }
  for (const b of BASE_TERMS) {
    if (q.includes(b.toLowerCase())) bump('t_fact', 1);
  }
  let selected = Object.entries(scores).filter(([, s]) => s > 0).sort((a, b) => b[1] - a[1]).map(([c]) => c);
  if (!selected.includes('t_fact') && (scores['t_fact'] || 0) > 0) selected.unshift('t_fact');
  if (selected.length === 0) selected = ['t_fact'];
  selected = selected.slice(0, 5); // 聚焦最多 5 张表，控制提示词长度
  const priority = { t_fact: 0, t_fs: 1, t_bi_sum: 2, t_coll: 3, t_coll_d: 4 };
  let tables = CATALOG.tables
    .filter(t => selected.includes(t.code))
    .filter(t => (Number(t.rows) || 0) > 0 || t.code === 't_fact' || t.code === 't_fs')
    .sort((a, b) => (priority[a.code] ?? 99) - (priority[b.code] ?? 99));
  if (tables.length === 0) {
    tables = CATALOG.tables.filter(t => ['t_fact', 't_fs'].includes(t.code));
  }
  return tables.slice(0, 5);
}

// 返回同时出现在 selected 表中的 JOIN 链接（记忆中的“链接”）
export function getJoinHints(selectedCodes) {
  if (!CATALOG) return [];
  const set = new Set(selectedCodes);
  return CATALOG.joins.filter(j => set.has(j.left) && set.has(j.right))
    .map(j => ({ pair: j.name, type: j.type, on: j.on, note: j.note }));
}

// ============================================================
// 3b. 运行时重建目录记忆（从库 introspect -> 生成 catalog -> 热重载）
// ============================================================
const __ROOT = fileURLToPath(new URL('..', import.meta.url));
const __NODE = fileURLToPath(new URL('../node.exe', import.meta.url));

function runScript(scriptRel) {
  return new Promise((resolve, reject) => {
    const script = fileURLToPath(new URL(scriptRel, import.meta.url));
    const p = spawn(__NODE, [script], { cwd: __ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
    let err = '';
    p.stderr.on('data', d => { err += d.toString(); });
    p.on('error', e => reject(e));
    p.on('close', code => code === 0 ? resolve() : reject(new Error(err || ('exit code ' + code))));
  });
}

// 重建字段→表→链接记忆：重新探查库结构、重新生成目录、热重载到内存
export async function refreshCatalog() {
  await runScript('../introspect_db.cjs');   // 库结构 -> schema_dump.json
  await runScript('../build_catalog.cjs');   // schema_dump.json -> schema_catalog.json
  const json = JSON.parse(readFileSync(
    fileURLToPath(new URL('../schema_catalog.json', import.meta.url)), 'utf8'));
  loadCatalogFrom(json);
  return { tables: CATALOG?.tables?.length || 0, joins: CATALOG?.joins?.length || 0 };
}

// ============================================================
// 4. 结果脱敏 / 答案还原（与表无关，按结果中文别名判断）
// ============================================================
export function desensitizeRows(rows, cols) {
  if (!rows || rows.length === 0 || !cols || cols.length === 0) {
    return { desensitizedRows: rows || [], tokenMap: {} };
  }
  const ENTITY_RE = /(客户|公司|科目|名称|部门|投资|被告|原告|案号|案件|车牌|customer|company|item|dept|defendant|plaintiff|case|vehicle)/i;
  const sensitiveCols = cols.filter(c => ENTITY_RE.test(c.label || '') || ENTITY_RE.test(c.key || ''));
  if (sensitiveCols.length === 0) return { desensitizedRows: rows, tokenMap: {} };
  const tokenMap = {};
  const counters = {};
  const out = rows.map(r => {
    const nr = { ...r };
    for (const c of sensitiveCols) {
      const v = r[c.key];
      if (v === null || v === undefined) continue;
      const sv = String(v);
      const prefix = prefixFor(c);
      let token = Object.keys(tokenMap).find(t => t.startsWith(prefix + '_') && tokenMap[t] === sv);
      if (!token) {
        counters[prefix] = (counters[prefix] || 0) + 1;
        token = `${prefix}_${String(counters[prefix]).padStart(3, '0')}`;
        tokenMap[token] = sv;
      }
      nr[c.key] = token;
    }
    return nr;
  });
  return { desensitizedRows: out, tokenMap };
}

export function restoreAnalysisTokens(analysis, tokenMap) {
  if (!analysis || !tokenMap || Object.keys(tokenMap).length === 0) return analysis;
  const tokens = Object.keys(tokenMap);
  const re = new RegExp(tokens.map(t => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'g');
  const replaceIn = (str) => (typeof str === 'string' ? str.replace(re, m => tokenMap[m]) : str);
  for (const k of ['summary', 'riskLevel']) {
    if (analysis[k]) analysis[k] = replaceIn(analysis[k]);
  }
  for (const arrKey of ['trends', 'anomalies', 'suggestions', 'followUps']) {
    if (Array.isArray(analysis[arrKey])) analysis[arrKey] = analysis[arrKey].map(replaceIn);
  }
  return analysis;
}

// ============================================================
// 5. 脱敏版系统提示词（目录驱动，自动支持多表）
// ============================================================
function renderTables(tables) {
  let s = '';
  for (const t of tables) {
    s += `\n【表 ${t.code}（${t.zh}）】${t.note ? ' — ' + t.note : ''}${Number(t.rows) ? `（约${t.rows}行）` : ''}\n`;
    for (const c of t.columns) {
      s += `  ${c.code} — ${c.zh}${c.key === 'PRI' ? ' (主键)' : ''}\n`;
    }
  }
  return s;
}

function renderMeasures() {
  let s = '? ????????????? financial-knowledge-base??\n';
  for (const metric of getMetricCatalog()) {
    const aliasText = metric.aliases.length ? ` aliases=[${metric.aliases.join(' / ')}]` : '';
    const relationText = metric.parent_metric ? ` parent=${metric.parent_metric}` : metric.children_metrics.length ? ` children=${metric.children_metrics.join(',')}` : '';
    s += `  - ${metric.metric_name} (${metric.metric_code}) @${metric.source_table || 'derived'} formula=${metric.formula || 'n/a'}${aliasText}${relationText}\n`;
  }
  return s;
}

function renderUnsupported() {

  if (!SEMANTIC.unsupported || Object.keys(SEMANTIC.unsupported).length === 0) return '';
  let s = '❌ 数据库不支持的指标（若用户要求，请只生成可查指标并在结果中说明无数据）：\n';
  for (const [name, reason] of Object.entries(SEMANTIC.unsupported)) {
    s += `  - ${name}（${reason}）\n`;
  }
  return s;
}

function renderJoins(hints) {
  if (!hints || hints.length === 0) return '';
  let s = '\n【跨表关联（JOIN）记忆 — 用你自定的表别名，ON 两侧字段需对应】\n';
  for (const h of hints) {
    s += `  • ${h.pair} [${h.type === 'hard' ? '可直接等值' : '需名称归一/谨慎'}]:\n    ${h.on}\n    （${h.note}）\n`;
  }
  return s;
}

export function buildMysqlSystemPrompt(question) {
  const tables = selectRelevantTables(question);
  const multi = tables.length > 1;
  const hints = getJoinHints(tables.map(t => t.code));
  const deptList = SEMANTIC.businessDepts.join('、');

  const schema = renderTables(tables);
  const joins = renderJoins(hints);
  const measures = renderMeasures();
  const unsupported = renderUnsupported();

  let examples = '';
  if (multi) {
    examples = `
【多表 JOIN 示例】法羽部门含税收入 vs 部门毛利:
\`\`\`sql
SELECT a.f_t_fact_dept_analysis AS 部门,
  SUM(CASE WHEN a.f_t_fact_level1_subject LIKE '%含税收入%' AND a.f_t_fact_metric_kind='amount' THEN a.f_t_fact_amount ELSE 0 END) AS 含税收入,
  b.f_t_kpi_gross_profit AS 部门毛利
FROM t_fact a JOIN t_kpi b ON a.f_t_fact_dept_analysis = b.f_t_kpi_dept_name_norm AND a.f_t_fact_report_month = b.f_t_kpi_report_month
WHERE a.f_t_fact_dept_analysis='法羽' AND YEAR(a.f_t_fact_report_month)=2026
GROUP BY a.f_t_fact_dept_analysis, b.f_t_kpi_gross_profit LIMIT 20
\`\`\`
【多表 JOIN 示例】各公司资产负债率（资产负债表+公司主表）:
\`\`\`sql
SELECT co.f_t_co_name AS 公司,
  SUM(bs.f_t_bs_total_liabilities)/NULLIF(SUM(bs.f_t_bs_total_assets),0) AS 资产负债率
FROM t_bs bs JOIN t_co co ON bs.f_t_bs_company_id = co.f_t_co_id
WHERE bs.f_t_bs_year=2025
GROUP BY co.f_t_co_name LIMIT 50
\`\`\``;
  } else {
    examples = `
【单表交叉表(客户×月份) 示例】法羽所有客户近3个月含税收入:
\`\`\`sql
SELECT f_t_fact_customer_name_norm AS 客户名称,
  SUM(CASE WHEN MONTH(f_t_fact_report_month)=1 AND f_t_fact_level1_subject LIKE '%含税收入%' AND f_t_fact_metric_kind='amount' THEN f_t_fact_amount ELSE 0 END) AS \`1月\`,
  SUM(CASE WHEN MONTH(f_t_fact_report_month)=2 AND f_t_fact_level1_subject LIKE '%含税收入%' AND f_t_fact_metric_kind='amount' THEN f_t_fact_amount ELSE 0 END) AS \`2月\`,
  SUM(CASE WHEN MONTH(f_t_fact_report_month)=3 AND f_t_fact_level1_subject LIKE '%含税收入%' AND f_t_fact_metric_kind='amount' THEN f_t_fact_amount ELSE 0 END) AS \`3月\`
FROM t_fact
WHERE f_t_fact_dept_analysis='法羽' AND YEAR(f_t_fact_report_month)=2026 AND f_t_fact_customer_name_norm IS NOT NULL AND f_t_fact_customer_name_norm!=''
GROUP BY f_t_fact_customer_name_norm ORDER BY \`1月\` DESC LIMIT 50
\`\`\``;
  }

  return `你是财务数据分析师。数据库表名/字段名已脱敏为代号，你只能用代号写SQL（服务端执行前自动还原）。
⚠️ 如果用户要求生成「部门×指标」矩阵表、经营分析矩阵、或同时提到5+个部门和3+个指标，这不是你该处理的查询——系统会走专门的确定性计算引擎。你只需处理单指标/少部门的常规SQL查询即可。
绝对禁止写出任何真实字段名（如 customer_name_norm / dept_analysis / amount 等）。
${multi ? '本次查询可能涉及多张表，请用 JOIN 关联，并用表别名限定每个字段（如 a.f_t_fact_amount）。' : '本次主要是单表查询，用 t_fact 即可。'}

【可用表与字段】${schema}${joins}
【部门列表 f_t_fact_dept_analysis 可用值】${deptList}
⚠️ 部门过滤直接用用户原话：WHERE f_t_fact_dept_analysis='法羽'；多部门 IN('法羽','烁法')

${measures}${unsupported}
【SQL规则】
1. 只写 SELECT；必须有 LIMIT≤500；禁止注释(--或/* */)
2. 列别名用中文，不加单位后缀（不要写"1月(十万)"）
3. 多表时务必用表别名限定每个字段；时间用 YEAR(f_t_fact_report_month)/MONTH(f_t_fact_report_month)；科目用 f_t_fact_level1_subject LIKE '%...%'
4. 交叉表用 CASE WHEN 行转列（MariaDB无PIVOT）；除零用 NULLIF
5. ⚠️ 必须输出完整可执行的SQL，不要截断！确保每个SELECT有FROM、CASE WHEN有END、GROUP BY列间有逗号、JOIN有ON
6. 关联字段必须用上面"跨表关联"给出的键；不要凭空臆造关联字段
7. ⚠️【管报总额行规则（极重要）】管理报表(f_t_fact)每个科目有"总额行"和"明细行"两类：
   · is_summary_row=1（汇总行）：该科目的月度总额，f_t_fact_customer_name_norm 为空，f_t_fact_level2_subject 为空
   · is_summary_row=0（明细行）：按客户/二级科目拆分，f_t_fact_customer_name_norm 非空
   → 计算「某部门某科目月度总额」必须加 AND f_t_fact_is_summary_row=1，否则会把"总额+所有客户明细"全部相加导致数值翻倍！
   → 计算「某部门各客户收入」则加 AND f_t_fact_is_summary_row=0 AND f_t_fact_customer_name_norm IS NOT NULL AND f_t_fact_customer_name_norm!=''（只取客户明细行）
   → ❌ 错误示例：SUM(amount) WHERE level1_subject LIKE '%含税收入%'（翻倍）
   → ✅ 正确示例：SUM(amount) WHERE level1_subject LIKE '%含税收入%' AND f_t_fact_is_summary_row=1
8. ⚠️【部门数据源归属】先判断用户说的部门在哪张表，再去对应表查：
   · 用管理报表(f_t_fact, 按 f_t_fact_dept_analysis)：金融事业部、阿里事业部、内容平台事业部、本地生活事业部、京东事业部、知识产权事业部、大湾战区、解决方案部、法羽(=保险+诉责险汇总)、烁法(=增值业务部)、跃迁
   · 用财务报表(f_t_fs利润表 / t_bs资产负债表, 按 company_short_name)：宝单侠、品维、亿中达、星法云、烨律通、律创数科、百信诚、贵州律通、公法
   · 混查多个部门时，注意它们可能来自不同表（如"法羽和宝单侠"需分别查 t_fact 和 t_fs，再用 UNION 合并）
9. ⚠️ 前五大客户收入占比：管报部门可从 f_t_fact 算（取 is_summary_row=0 客户明细行，按金额 TOP5 求和/总额）；
   财报部门无客户维度，留空说明即可。${examples}`;
}

export default {
  TABLE_MAP, COLUMN_MAP, SEMANTIC,
  restoreSql, desensitizeRows, restoreAnalysisTokens, buildMysqlSystemPrompt,
  selectRelevantTables, getJoinHints, getCatalog, refreshCatalog,
};
