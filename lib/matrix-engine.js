import mysql from 'mysql2/promise';
import {
  getDepartmentCatalog,
  getMetricCatalog,
  getMetricByCode,
  resolveDepartments as resolveDepartmentsFromRegistry,
  resolveMetrics as resolveMetricsFromRegistry,
} from './financial-knowledge-base.js';
import { resolveComparisonSemantics } from './comparison-resolver.js';
import { resolveTimeGrain } from './time-grain-resolver.js';

export const DEPTS = getDepartmentCatalog().map((dept) => ({
  label: dept.key,
  source: dept.source,
  lookup: dept.lookup || dept.key,
  aliases: [...dept.aliases],
}));

export const METRIC_KEYWORDS = Object.fromEntries(
  getMetricCatalog().map((metric) => [metric.metric_name, [metric.metric_name, ...metric.aliases]])
);

const metricName = (code) => getMetricByCode(code)?.metric_name || code;
const MONEY_METRICS = new Set(['tax_income', 'sales_amount', 'cost', 'lawyer_cost', 'gross_profit', 'operation_cost', 'management_sale_expense', 'net_profit', 'occupied_capital', 'receivable_amount'].map(metricName));
const RATIO_METRICS = new Set(['gross_profit_rate', 'net_profit_rate', 'top5_customer_income_ratio'].map(metricName));
const VALUE_METRICS = new Set(['capital_turnover_ratio'].map(metricName));
const FAST_MONTH_TABLE_METRICS = new Set(['tax_income', 'sales_amount', 'cost', 'gross_profit', 'gross_profit_rate', 'operation_cost', 'management_sale_expense', 'net_profit', 'net_profit_rate'].map(metricName));
const MATRIX_METRICS = new Set(['tax_income', 'sales_amount', 'top5_customer_income_ratio', 'gross_profit_rate', 'net_profit_rate', 'capital_turnover_ratio', 'occupied_capital'].map(metricName));

function isMysqlEnabled() {
  const t = String(process.env.DB_TYPE || '').toLowerCase();
  if (t.includes('mysql') || t === 'mariadb') return true;
  return !!(process.env.DB_HOST || process.env.DB_NAME || process.env.DB_USER);
}

function getMysqlCfg() {
  return {
    host: process.env.DB_HOST || 'localhost',
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASS || '',
    database: process.env.DB_NAME || 'finance',
  };
}

async function withRunner(db, fn) {
  if (db?.prepare) {
    return fn(async (sql, params = []) => db.prepare(sql).all(...params));
  }
  const conn = await mysql.createConnection(getMysqlCfg());
  try {
    return await fn(async (sql, params = []) => {
      const [rows] = await conn.execute(sql, params);
      return rows;
    });
  } finally {
    await conn.end().catch(() => {});
  }
}

const num = (v) => (v === null || v === undefined || Number.isNaN(Number(v)) ? null : Number(v));
const normalizeQuestion = (question) => String(question || '').replace(/\s+/g, '');

function formatMoney(value) {
  return value === null ? '' : Math.round(value);
}

function formatRatio(value) {
  return value === null ? '' : `${(value * 100).toFixed(1)}%`;
}

function formatValue(value) {
  return value === null ? '' : Number(value).toFixed(2);
}

function formatMetricValue(metric, value, { forTable = false } = {}) {
  if (value === null || value === undefined) return '';
  if (!forTable) return value;
  if (MONEY_METRICS.has(metric)) return formatMoney(value);
  if (RATIO_METRICS.has(metric)) return formatRatio(value);
  if (VALUE_METRICS.has(metric)) return formatValue(value);
  return value;
}

function formatMetricDiffValue(metric, value) {
  if (value === null || value === undefined) return '';
  if (RATIO_METRICS.has(metric)) return `${(value * 100).toFixed(1)}个百分点`;
  return formatMetricValue(metric, value, { forTable: true });
}

function matchDeptCandidate(candidate = '') {
  const text = String(candidate || '');
  return DEPTS.find((dept) =>
    text.includes(dept.label) ||
    dept.label.includes(text) ||
    dept.aliases.some((alias) => text.includes(alias) || alias.includes(text))
  ) || null;
}

function extractPreferredDept(question) {
  const q = normalizeQuestion(question);
  const patterns = [
    /需要的是(.+?)(?:的数据|这个部门|部门|事业部|战区|公司)/,
    /(?:只要|只看|只查|仅查询)(.+?)(?:的数据|这个部门|部门|事业部|战区|公司)?/,
    /对(.+?)进行分析/,
  ];
  for (const pattern of patterns) {
    const match = q.match(pattern);
    if (!match) continue;
    const dept = matchDeptCandidate(match[1]);
    if (dept) return dept;
  }
  return null;
}

function mentionedDepts(question) {
  const q = normalizeQuestion(question);
  const preferred = extractPreferredDept(question);
  if (preferred) return [preferred];

  const matched = [];
  for (const dept of DEPTS) {
    const hits = [dept.label, ...dept.aliases]
      .map((token) => ({ token, index: q.indexOf(token) }))
      .filter((item) => item.index >= 0)
      .sort((a, b) => a.index - b.index);
    if (hits.length) matched.push({ dept, index: hits[0].index });
  }
  return matched.sort((a, b) => a.index - b.index).map((item) => item.dept);
}

function mentionedMetricsV2(question) {
  const q = normalizeQuestion(question);
  const found = [];
  const metricEntries = Object.entries(METRIC_KEYWORDS)
    .map(([metric, aliases]) => ({ metric, aliases: [...aliases].sort((a, b) => b.length - a.length) }));

  const aliasIndexOf = (alias) => {
    const idx = q.indexOf(alias);
    if (idx < 0) return -1;
    const nextChar = q[idx + alias.length] || '';
    if ((alias === '毛利' || alias === '毛利润') && nextChar === '率') return -1;
    if ((alias === '净利润' || alias === '净利' || alias === '业务利润') && nextChar === '率') return -1;
    return idx;
  };

  for (const { metric, aliases } of metricEntries) {
    const hits = aliases
      .map((alias) => ({ alias, index: aliasIndexOf(alias) }))
      .filter((item) => item.index >= 0)
      .sort((a, b) => a.index - b.index);
    if (hits.length) found.push({ metric, index: hits[0].index });
  }

  return [...new Set(found.sort((a, b) => a.index - b.index).map((item) => item.metric))];
}

function explicitAxisIntent(question) {
  const q = String(question || '');
  return {
    monthColumns: /(?:列表头|列头|横轴).*(?:月份|月)|(?:月份|月).*(?:列表头|列头|横轴)/.test(q),
    monthRows: /(?:行表头|行头|竖轴).*(?:月份|月)|(?:月份|月).*(?:行表头|行头|竖轴)/.test(q),
    metricColumns: /(?:列表头|列头|横轴).*指标|指标.*(?:列表头|列头|横轴)/.test(q),
    metricRows: /(?:行表头|行头|竖轴).*指标|指标.*(?:行表头|行头|竖轴)/.test(q),
    deptColumns: /(?:按列排|列为|列头是).*(?:部门|事业部|战区|投资企业|公司)/.test(q),
    metricRowsExplicit: /(?:按行排|行为|行表头是).*(?:指标|科目)/.test(q),
  };
}

function wantsTotalColumn(question) {
  return /总计|合计|汇总|年度总计|最后一列/.test(String(question || ''));
}

function wantsMonthly(question) {
  return /每个月|各个月|逐月|按月|按月份|月度明细|月度趋势|月份为列|月份为横轴|列表头是月份|列头是月份|月份指标表|按列排.*月份|\d+个月份/.test(String(question || ''));
}

function wantsTrend(question) {
  return /趋势|走势|变化|折线图|趋势图/.test(String(question || ''));
}

function wantsAllCustomers(question) {
  return /所有客户|全部客户|各客户|每个客户|客户明细/.test(String(question || ''));
}

function wantsCombinedTotal(question) {
  return /总的|总和|合起来|累计|汇总|总额|季度总|季度总额|季度总的/.test(String(question || ''));
}

function wantsComparison(question) {
  return /对比|同比|环比|相比|较上|去年|上年|同期|差值|增减/.test(String(question || ''));
}

function buildPeriods(startYear, startMonth, endYear, endMonth) {
  const periods = [];
  let y = Number(startYear);
  let m = Number(startMonth);
  while (y < endYear || (y === endYear && m <= endMonth)) {
    periods.push({ year: y, month: m });
    m += 1;
    if (m > 12) {
      m = 1;
      y += 1;
    }
    if (periods.length > 60) break;
  }
  return periods;
}

export function parsePeriod(question) {
  const q = normalizeQuestion(question);
  const currentYear = Number(new Date().getFullYear());

  let m = q.match(/(20\d{2})年(\d{1,2})(?:月|月份)?(?:到|至|-|~)(20\d{2})年(\d{1,2})(?:月|月份)?/);
  if (m) {
    const periods = buildPeriods(Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4]));
    return {
      year: Number(m[1]),
      months: periods.filter((p) => p.year === Number(m[1])).map((p) => p.month),
      periods,
      label: `${m[1]}年${m[2]}月-${m[3]}年${m[4]}月`,
    };
  }

  m = q.match(/(20\d{2})-(\d{1,2})(?:到|至|-|~)(20\d{2})-(\d{1,2})/);
  if (m) {
    const periods = buildPeriods(Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4]));
    return {
      year: Number(m[1]),
      months: periods.filter((p) => p.year === Number(m[1])).map((p) => p.month),
      periods,
      label: `${m[1]}-${String(m[2]).padStart(2, '0')}至${m[3]}-${String(m[4]).padStart(2, '0')}`,
    };
  }

  m = q.match(/(20\d{2})年(\d{1,2})(?:月|月份)?(?:到|至|-|~)(\d{1,2})(?:月|月份)?/);
  if (m) {
    const year = Number(m[1]);
    const periods = buildPeriods(year, Number(m[2]), year, Number(m[3]));
    return {
      year,
      months: periods.map((p) => p.month),
      periods,
      label: `${year}年${m[2]}月-${m[3]}月`,
    };
  }

  m = q.match(/(20\d{2})-(\d{1,2})(?:到|至|-|~)(\d{1,2})/);
  if (m) {
    const year = Number(m[1]);
    const periods = buildPeriods(year, Number(m[2]), year, Number(m[3]));
    return {
      year,
      months: periods.map((p) => p.month),
      periods,
      label: `${year}-${String(m[2]).padStart(2, '0')}至${String(m[3]).padStart(2, '0')}`,
    };
  }

  m = q.match(/(20\d{2})Q([1-4])/i);
  if (m) {
    const year = Number(m[1]);
    const qn = Number(m[2]);
    const months = [qn * 3 - 2, qn * 3 - 1, qn * 3];
    return {
      year,
      months,
      periods: months.map((month) => ({ year, month })),
      label: `${year}Q${qn}`,
    };
  }

  if (/全年|年度/.test(q)) {
    const year = Number((q.match(/(20\d{2})年?/) || [])[1] || currentYear);
    const months = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
    return {
      year,
      months,
      periods: months.map((month) => ({ year, month })),
      label: `${year}年全年`,
    };
  }

  m = q.match(/(20\d{2})年(\d{1,2})(?:月|月份)/);
  if (m) {
    const year = Number(m[1]);
    const month = Number(m[2]);
    return {
      year,
      months: [month],
      periods: [{ year, month }],
      label: `${year}年${month}月`,
    };
  }

  m = q.match(/(20\d{2})-(\d{1,2})/);
  if (m) {
    const year = Number(m[1]);
    const month = Number(m[2]);
    return {
      year,
      months: [month],
      periods: [{ year, month }],
      label: `${year}-${String(month).padStart(2, '0')}`,
    };
  }

  const explicitMonths = [...q.matchAll(/(\d{1,2})月/g)].map((x) => Number(x[1]));
  const year = Number((q.match(/(20\d{2})年?/) || [])[1] || currentYear);
  if (explicitMonths.length > 0) {
    const months = [...new Set(explicitMonths)].sort((a, b) => a - b);
    return {
      year,
      months,
      periods: months.map((month) => ({ year, month })),
      label: `${year}年${months[0]}月-${months[months.length - 1]}月`,
    };
  }

  const defaultMonths = [1, 2, 3];
  return {
    year,
    months: defaultMonths,
    periods: defaultMonths.map((month) => ({ year, month })),
    label: `${year}年1-3月`,
  };
}

function extractRelativeMonthCount(question) {
  const q = normalizeQuestion(question);
  const m = q.match(/近(\d{1,2})个月/);
  if (m) return Number(m[1]);
  if (/近十五个月/.test(q)) return 15;
  if (/近十二个月/.test(q)) return 12;
  if (/近六个月/.test(q)) return 6;
  if (/近三个月/.test(q)) return 3;
  return null;
}

function buildMonthPeriodsFromAnchor(endYear, endMonth, monthCount) {
  const periods = [];
  let y = Number(endYear);
  let m = Number(endMonth);
  for (let i = 0; i < monthCount; i += 1) {
    periods.push({ year: y, month: m });
    m -= 1;
    if (m < 1) {
      m = 12;
      y -= 1;
    }
  }
  periods.reverse();
  const first = periods[0];
  const last = periods[periods.length - 1];
  return {
    year: first.year,
    months: periods.filter((p) => p.year === first.year).map((p) => p.month),
    periods,
    label: `${first.year}-${String(first.month).padStart(2, '0')}至${last.year}-${String(last.month).padStart(2, '0')}`,
  };
}

async function resolveLatestAvailableMonth(run, dept) {
  if (dept?.source === 'caibao') {
    const rows = await run(
      `SELECT YEAR(MAX(report_month)) AS y, MONTH(MAX(report_month)) AS m
       FROM mgmt_dwd_financial_statement
       WHERE company_short_name = ?
         AND report_month IS NOT NULL
         AND amount IS NOT NULL
         AND amount <> 0`,
      [dept.lookup]
    );
    if (rows?.[0]?.y && rows?.[0]?.m) return { year: Number(rows[0].y), month: Number(rows[0].m) };
  }

  if (dept?.lookup) {
    const rows = await run(
      `SELECT YEAR(MAX(report_month)) AS y, MONTH(MAX(report_month)) AS m
       FROM mgmt_dwd_management_report_monthly
       WHERE dept_analysis = ?
         AND metric_kind='amount'
         AND is_summary_row=1
         AND amount IS NOT NULL
         AND amount <> 0`,
      [dept.lookup]
    );
    if (rows?.[0]?.y && rows?.[0]?.m) return { year: Number(rows[0].y), month: Number(rows[0].m) };
  }

  const fallback = await run(
    `SELECT YEAR(MAX(report_month)) AS y, MONTH(MAX(report_month)) AS m
     FROM mgmt_dwd_management_report_monthly
     WHERE metric_kind='amount'
       AND is_summary_row=1
       AND amount IS NOT NULL
       AND amount <> 0`,
    []
  );
  if (fallback?.[0]?.y && fallback?.[0]?.m) return { year: Number(fallback[0].y), month: Number(fallback[0].m) };
  return null;
}

async function resolvePeriod(run, question, dept = null) {
  const relativeMonthCount = extractRelativeMonthCount(question);
  if (!relativeMonthCount) return parsePeriod(question);
  const anchor = await resolveLatestAvailableMonth(run, dept);
  if (!anchor) return parsePeriod(question);
  return buildMonthPeriodsFromAnchor(anchor.year, anchor.month, relativeMonthCount);
}

function periodWhere(period, column = 'report_month') {
  return {
    sql: '(' + period.periods.map(() => `(YEAR(${column})=? AND MONTH(${column})=?)`).join(' OR ') + ')',
    params: period.periods.flatMap((p) => [p.year, p.month]),
  };
}

function periodKey({ year, month }) {
  return `${year}-${String(month).padStart(2, '0')}`;
}

export function detectMatrixIntent(question) {
  if (!isMysqlEnabled()) return { isMatrix: false, confidence: 0, matchedDepts: [], matchedMetrics: [] };
  const q = String(question || '');
  const depts = mentionedDepts(q);
  const metrics = mentionedMetricsV2(q).filter((metric) => MATRIX_METRICS.has(metric));
  const axis = explicitAxisIntent(q);
  const explicitMatrix = /矩阵|交叉表|按列排|按行排|投资企业/.test(q);
  const wantsSummary = /总额数|汇总数|汇总金额|总额/.test(q) && !wantsMonthly(q);
  if (depts.length >= 2 && metrics.length >= 2 && (explicitMatrix || (axis.deptColumns && axis.metricRowsExplicit) || wantsSummary)) {
    return {
      isMatrix: true,
      confidence: 0.96,
      reason: explicitMatrix ? 'explicit matrix wording' : 'multi-dept metric cross table',
      matchedDepts: depts.map((d) => d.label),
      matchedMetrics: metrics,
    };
  }
  return { isMatrix: false, confidence: 0, matchedDepts: depts.map((d) => d.label), matchedMetrics: metrics };
}

export function detectDeterministicIntent(question) {
  if (!isMysqlEnabled()) return { isDeterministic: false, reason: 'not-mysql' };

  const matrixIntent = detectMatrixIntent(question);
  if (matrixIntent.isMatrix) {
    return {
      isDeterministic: true,
      kind: 'matrix',
      reason: matrixIntent.reason,
      matchedDepts: matrixIntent.matchedDepts,
      matchedMetrics: matrixIntent.matchedMetrics,
    };
  }

  const registryDepts = resolveDepartmentsFromRegistry(question)
    .map((dept) => ({
      label: dept.key,
      source: dept.source,
      lookup: dept.lookup || dept.key,
      aliases: dept.aliases || [],
    }))
    .filter(Boolean);
  const depts = registryDepts.length ? registryDepts : mentionedDepts(question);
  const registryMetrics = resolveMetricsFromRegistry(question).map((metric) => metric.key);
  const metrics = registryMetrics.length ? registryMetrics : mentionedMetricsV2(question);
  const axis = explicitAxisIntent(question);
  const monthly = wantsMonthly(question);
  const trend = wantsTrend(question);
  const period = parsePeriod(question);
  const comparison = resolveComparisonSemantics({
    question,
    departments: depts.map((item) => item.label),
    metrics,
    time: {
      periods: period?.periods || [],
      relativeMonthCount: extractRelativeMonthCount(question),
    },
  });
  const timeGrain = resolveTimeGrain({
    question,
    time: {
      periods: period?.periods || [],
      relativeMonthCount: extractRelativeMonthCount(question),
    },
    metrics,
    comparison,
  });

  if (depts.length === 1 && comparison.axis === 'period' && metrics.length >= 1) {
    return {
      isDeterministic: true,
      kind: monthly ? 'period-compare-monthly' : 'period-compare',
      reason: 'comparison query',
      matchedDepts: depts.map((d) => d.label),
      matchedMetrics: metrics,
    };
  }

  if (depts.length >= 2 && comparison.axis === 'entity' && monthly && metrics.length >= 1) {
    return {
      isDeterministic: true,
      kind: 'monthly-trend',
      reason: 'multi-department monthly comparison',
      matchedDepts: depts.map((d) => d.label),
      matchedMetrics: metrics,
    };
  }

  if (depts.length === 1 && comparison.axis === 'metric' && metrics.length >= 2 && timeGrain.grain === 'month') {
    const metricTrendSet = metrics.filter((metric) => FAST_MONTH_TABLE_METRICS.has(metric));
    return {
      isDeterministic: true,
      kind: 'month-metric-table',
      reason: 'metric comparison monthly trend',
      matchedDepts: depts.map((d) => d.label),
      matchedMetrics: metricTrendSet.length ? metricTrendSet : metrics,
    };
  }

  if (depts.length === 1 && /应收账款/.test(String(question || ''))) {
    return {
      isDeterministic: true,
      kind: 'receivable-summary',
      reason: 'receivable summary query',
      matchedDepts: depts.map((d) => d.label),
      matchedMetrics: ['应收账款'],
    };
  }

  if (depts.length === 1 && wantsAllCustomers(question) && wantsCombinedTotal(question) && metrics.length >= 1) {
    return {
      isDeterministic: true,
      kind: 'customer-period-total',
      reason: 'customer aggregated total query',
      matchedDepts: depts.map((d) => d.label),
      matchedMetrics: metrics,
    };
  }

  if (depts.length === 1 && trend && wantsAllCustomers(question) && metrics.length >= 1) {
    return {
      isDeterministic: true,
      kind: 'customer-monthly-trend',
      reason: 'customer trend query',
      matchedDepts: depts.map((d) => d.label),
      matchedMetrics: metrics,
    };
  }

  if (depts.length >= 1 && trend && metrics.length >= 1) {
    return {
      isDeterministic: true,
      kind: 'monthly-trend',
      reason: 'trend query',
      matchedDepts: depts.map((d) => d.label),
      matchedMetrics: metrics,
    };
  }

  const monthMetrics = metrics.filter((metric) => FAST_MONTH_TABLE_METRICS.has(metric));
  if (depts.length >= 1 && metrics.length > 0 && !monthly && !trend && !axis.monthColumns && !axis.monthRows && !axis.metricColumns && !axis.metricRows) {
    return { isDeterministic: true, kind: 'metric-summary', reason: 'department metric query', matchedDepts: depts.map((d) => d.label), matchedMetrics: metrics };
  }
  if (depts.length !== 1) {
    return {
      isDeterministic: false,
      reason: depts.length > 1 ? 'multi-dept-query' : 'no-single-dept',
      matchedDepts: depts.map((d) => d.label),
      matchedMetrics: metrics,
    };
  }

  if (axis.monthColumns && axis.metricRows && monthMetrics.length > 0) {
    return { isDeterministic: true, kind: 'month-metric-table', reason: 'explicit month columns and metric rows', matchedDepts: depts.map((d) => d.label), matchedMetrics: monthMetrics };
  }
  if (axis.monthRows && axis.metricColumns && monthMetrics.length > 0) {
    return { isDeterministic: true, kind: 'month-metric-rows', reason: 'explicit month rows and metric columns', matchedDepts: depts.map((d) => d.label), matchedMetrics: monthMetrics };
  }
  if (monthly && monthMetrics.length > 0) {
    return { isDeterministic: true, kind: 'month-metric-table', reason: 'monthly table query', matchedDepts: depts.map((d) => d.label), matchedMetrics: monthMetrics };
  }
  if (metrics.length > 0) {
    return { isDeterministic: true, kind: 'metric-summary', reason: 'department metric query', matchedDepts: depts.map((d) => d.label), matchedMetrics: metrics };
  }
  return { isDeterministic: false, reason: 'no-supported-metrics', matchedDepts: depts.map((d) => d.label), matchedMetrics: metrics };
}

async function queryGuanbaoMonthlyParts(run, deptAnalysis, period) {
  const where = periodWhere(period, 'report_month');
  const rows = await run(
    `SELECT YEAR(report_month) AS y, MONTH(report_month) AS m,
       SUM(CASE WHEN level1_subject LIKE '%含税收入%' THEN amount END) AS sales,
       COUNT(CASE WHEN level1_subject LIKE '%含税收入%' THEN 1 END) AS salesCount,
       SUM(CASE WHEN level1_subject LIKE '%律师成本%' THEN amount END) AS cost,
       COUNT(CASE WHEN level1_subject LIKE '%律师成本%' THEN 1 END) AS costCount,
       SUM(CASE WHEN level1_subject LIKE '%运营成本%' THEN amount END) AS operating,
       COUNT(CASE WHEN level1_subject LIKE '%运营成本%' THEN 1 END) AS operatingCount,
       SUM(CASE WHEN level1_subject LIKE '%管理&销售费用%' THEN amount END) AS mgmtSales,
       COUNT(CASE WHEN level1_subject LIKE '%管理&销售费用%' THEN 1 END) AS mgmtSalesCount
     FROM mgmt_dwd_management_report_monthly
     WHERE dept_analysis = ?
       AND metric_kind='amount'
       AND is_summary_row=1
       AND ${where.sql}
     GROUP BY YEAR(report_month), MONTH(report_month)
     ORDER BY YEAR(report_month), MONTH(report_month)`,
    [deptAnalysis, ...where.params]
  );

  const byMonth = new Map();
  const total = { sales: null, salesCount: 0, cost: null, costCount: 0, operating: null, operatingCount: 0, mgmtSales: null, mgmtSalesCount: 0 };

  for (const row of rows) {
    const parts = {
      sales: num(row.sales),
      salesCount: Number(row.salesCount || 0),
      cost: num(row.cost),
      costCount: Number(row.costCount || 0),
      operating: num(row.operating),
      operatingCount: Number(row.operatingCount || 0),
      mgmtSales: num(row.mgmtSales),
      mgmtSalesCount: Number(row.mgmtSalesCount || 0),
    };
    byMonth.set(periodKey({ year: Number(row.y), month: Number(row.m) }), parts);
    if (parts.salesCount > 0) { total.sales = (total.sales || 0) + (parts.sales || 0); total.salesCount += parts.salesCount; }
    if (parts.costCount > 0) { total.cost = (total.cost || 0) + (parts.cost || 0); total.costCount += parts.costCount; }
    if (parts.operatingCount > 0) { total.operating = (total.operating || 0) + (parts.operating || 0); total.operatingCount += parts.operatingCount; }
    if (parts.mgmtSalesCount > 0) { total.mgmtSales = (total.mgmtSales || 0) + (parts.mgmtSales || 0); total.mgmtSalesCount += parts.mgmtSalesCount; }
  }

  return { byMonth, total };
}

async function queryCaibaoMonthlyParts(run, companyShortName, period) {
  const where = periodWhere(period, 'report_month');
  const rows = await run(
    `SELECT YEAR(report_month) AS y, MONTH(report_month) AS m,
       SUM(CASE WHEN statement_type='利润表' AND account_item LIKE '一、营业收入%' THEN amount END) AS sales,
       COUNT(CASE WHEN statement_type='利润表' AND account_item LIKE '一、营业收入%' THEN 1 END) AS salesCount,
       SUM(CASE WHEN statement_type='利润表' AND account_item LIKE '减：营业成本%' THEN amount END) AS cost,
       COUNT(CASE WHEN statement_type='利润表' AND account_item LIKE '减：营业成本%' THEN 1 END) AS costCount,
       SUM(CASE WHEN statement_type='利润表' AND account_item LIKE '四、净利润%' THEN amount END) AS netprofit,
       COUNT(CASE WHEN statement_type='利润表' AND account_item LIKE '四、净利润%' THEN 1 END) AS netprofitCount
     FROM mgmt_dwd_financial_statement
     WHERE company_short_name = ?
       AND report_month IS NOT NULL
       AND ${where.sql}
     GROUP BY YEAR(report_month), MONTH(report_month)
     ORDER BY YEAR(report_month), MONTH(report_month)`,
    [companyShortName, ...where.params]
  );

  const byMonth = new Map();
  const total = { sales: null, salesCount: 0, cost: null, costCount: 0, netprofit: null, netprofitCount: 0 };

  for (const row of rows) {
    const parts = {
      sales: num(row.sales),
      salesCount: Number(row.salesCount || 0),
      cost: num(row.cost),
      costCount: Number(row.costCount || 0),
      netprofit: num(row.netprofit),
      netprofitCount: Number(row.netprofitCount || 0),
    };
    byMonth.set(periodKey({ year: Number(row.y), month: Number(row.m) }), parts);
    if (parts.salesCount > 0) { total.sales = (total.sales || 0) + (parts.sales || 0); total.salesCount += parts.salesCount; }
    if (parts.costCount > 0) { total.cost = (total.cost || 0) + (parts.cost || 0); total.costCount += parts.costCount; }
    if (parts.netprofitCount > 0) { total.netprofit = (total.netprofit || 0) + (parts.netprofit || 0); total.netprofitCount += parts.netprofitCount; }
  }

  return { byMonth, total };
}

function metricFromGuanbaoParts(metric, parts) {
  if (!parts) return null;
  const sales = parts.salesCount > 0 ? num(parts.sales) : null;
  const cost = parts.costCount > 0 ? num(parts.cost) : null;
  const operating = parts.operatingCount > 0 ? num(parts.operating) : null;
  const mgmtSales = parts.mgmtSalesCount > 0 ? num(parts.mgmtSales) : null;
  const net = sales !== null && cost !== null && operating !== null && mgmtSales !== null ? sales - cost - operating - mgmtSales : null;

  if (metric === '含税收入') return sales;
  if (metric === '销售额') return sales;
  if (metric === '律师成本') return cost;
  if (metric === '成本') return cost;
  if (metric === '毛利') return sales !== null && cost !== null ? sales - cost : null;
  if (metric === '运营成本') return operating;
  if (metric === '管理销售费用') return mgmtSales;
  if (metric === '净利润') return net;
  if (metric === '毛利率') return sales !== null && cost !== null && sales !== 0 ? (sales - cost) / sales : null;
  if (metric === '净利润率') return sales !== null && net !== null && sales !== 0 ? net / sales : null;
  return null;
}

function metricFromCaibaoParts(metric, parts) {
  if (!parts) return null;
  const sales = parts.salesCount > 0 ? num(parts.sales) : null;
  const cost = parts.costCount > 0 ? num(parts.cost) : null;
  const net = parts.netprofitCount > 0 ? num(parts.netprofit) : null;

  if (metric === '销售额') return sales;
  if (metric === '成本') return cost;
  if (metric === '毛利') return sales !== null && cost !== null ? sales - cost : null;
  if (metric === '净利润') return net;
  if (metric === '毛利率') return sales !== null && cost !== null && sales !== 0 ? (sales - cost) / sales : null;
  if (metric === '净利润率') return sales !== null && net !== null && sales !== 0 ? net / sales : null;
  return null;
}

async function queryGuanbaoTop5Ratio(run, deptAnalysis, period) {
  const where = periodWhere(period, 'report_month');
  const totalRows = await run(
    `SELECT SUM(amount) AS sales
     FROM mgmt_dwd_management_report_monthly
     WHERE dept_analysis = ?
       AND metric_kind='amount'
       AND is_summary_row=1
       AND level1_subject LIKE '%含税收入%'
       AND ${where.sql}`,
    [deptAnalysis, ...where.params]
  );
  const sales = num(totalRows?.[0]?.sales);
  if (sales === null || sales === 0) return null;

  const topRows = await run(
    `SELECT customer_name_norm, SUM(amount) AS amt
     FROM mgmt_dwd_management_report_monthly
     WHERE dept_analysis = ?
       AND metric_kind='amount'
       AND is_summary_row=0
       AND customer_name_norm IS NOT NULL
       AND customer_name_norm <> ''
       AND level1_subject LIKE '%含税收入%'
       AND ${where.sql}
     GROUP BY customer_name_norm
     ORDER BY amt DESC
     LIMIT 5`,
    [deptAnalysis, ...where.params]
  );
  const top5 = topRows.reduce((sum, row) => sum + Number(row.amt || 0), 0);
  return top5 / sales;
}

async function summarizeGuanbaoDept(run, dept, period) {
  const parts = await queryGuanbaoMonthlyParts(run, dept.lookup, period);
  const sales = metricFromGuanbaoParts('销售额', parts.total);
  const cost = metricFromGuanbaoParts('成本', parts.total);
  const operating = metricFromGuanbaoParts('运营成本', parts.total);
  const mgmtSales = metricFromGuanbaoParts('管理销售费用', parts.total);
  const netProfit = metricFromGuanbaoParts('净利润', parts.total);
  return {
    含税收入: sales,
    销售额: sales,
    律师成本: cost,
    成本: cost,
    毛利: metricFromGuanbaoParts('毛利', parts.total),
    前五大客户收入占比: await queryGuanbaoTop5Ratio(run, dept.lookup, period),
    毛利率: metricFromGuanbaoParts('毛利率', parts.total),
    运营成本: operating,
    管理销售费用: mgmtSales,
    净利润: netProfit,
    净利润率: metricFromGuanbaoParts('净利润率', parts.total),
    资金周转率: null,
    占用资金: null,
    应收账款: null,
  };
}

async function summarizeCaibaoDept(run, dept, period) {
  const where = periodWhere(period, 'report_month');
  const profitRows = await run(
    `SELECT
       SUM(CASE WHEN statement_type='利润表' AND account_item LIKE '一、营业收入%' THEN amount END) AS sales,
       SUM(CASE WHEN statement_type='利润表' AND account_item LIKE '减：营业成本%' THEN amount END) AS cost,
       SUM(CASE WHEN statement_type='利润表' AND account_item LIKE '四、净利润%' THEN amount END) AS netprofit
     FROM mgmt_dwd_financial_statement
     WHERE company_short_name = ?
       AND report_month IS NOT NULL
       AND ${where.sql}`,
    [dept.lookup, ...where.params]
  );

  const bsRows = await run(
    `SELECT account_item, MAX(amount) AS amt
     FROM mgmt_dwd_financial_statement
     WHERE company_short_name = ?
       AND statement_type='资产负债表'
       AND report_month IS NOT NULL
       AND ${where.sql}
       AND account_item IN ('应收账款','应付职工薪酬','应付账款')
     GROUP BY account_item`,
    [dept.lookup, ...where.params]
  );

  const bs = {};
  for (const row of bsRows) bs[row.account_item] = Number(row.amt);

  const sales = num(profitRows?.[0]?.sales);
  const cost = num(profitRows?.[0]?.cost);
  const net = num(profitRows?.[0]?.netprofit);
  const rec = num(bs['应收账款']);
  const payStaff = num(bs['应付职工薪酬']);
  const pay = num(bs['应付账款']);
  const grossProfit = sales !== null && cost !== null ? sales - cost : null;

  return {
    销售额: sales,
    成本: cost,
    毛利: grossProfit,
    前五大客户收入占比: null,
    毛利率: sales !== null && cost !== null && sales !== 0 ? (sales - cost) / sales : null,
    运营成本: null,
    管理销售费用: null,
    净利润: net,
    净利润率: sales !== null && net !== null && sales !== 0 ? net / sales : null,
    资金周转率: sales !== null && rec !== null && rec !== 0 ? sales / rec : null,
    占用资金: rec !== null && payStaff !== null && pay !== null ? rec - payStaff - pay : null,
    应收账款: rec,
  };
}

async function summarizeDept(run, dept, period) {
  if (dept.source === 'guanbao') return summarizeGuanbaoDept(run, dept, period);
  return summarizeCaibaoDept(run, dept, period);
}

async function buildMonthlyTrendRows(run, dept, period, metric) {
  const parts = dept.source === 'guanbao'
    ? await queryGuanbaoMonthlyParts(run, dept.lookup, period)
    : await queryCaibaoMonthlyParts(run, dept.lookup, period);
  return period.periods.map((bucket) => {
    const key = periodKey(bucket);
    const value = dept.source === 'guanbao'
      ? metricFromGuanbaoParts(metric, parts.byMonth.get(key))
      : metricFromCaibaoParts(metric, parts.byMonth.get(key));
    return { 部门: dept.label, 月份: key, [metric]: value };
  });
}

async function buildCustomerMonthlyTrendRows(run, dept, period, metric) {
  if (dept.source !== 'guanbao') return [];
  const where = periodWhere(period, 'report_month');
  const metricFilter = metric === '成本'
    ? "level1_subject LIKE '%律师成本%'"
    : "level1_subject LIKE '%含税收入%'";
  const rows = await run(
    `SELECT customer_name_norm AS customer, YEAR(report_month) AS y, MONTH(report_month) AS m, SUM(amount) AS value
     FROM mgmt_dwd_management_report_monthly
     WHERE dept_analysis = ?
       AND metric_kind='amount'
       AND is_summary_row=0
       AND customer_name_norm IS NOT NULL
       AND customer_name_norm <> ''
       AND ${metricFilter}
       AND ${where.sql}
     GROUP BY customer_name_norm, YEAR(report_month), MONTH(report_month)
     ORDER BY customer_name_norm, YEAR(report_month), MONTH(report_month)`,
    [dept.lookup, ...where.params]
  );
  return rows.map((row) => ({
    客户名称: row.customer,
    月份: periodKey({ year: Number(row.y), month: Number(row.m) }),
    [metric]: num(row.value),
  }));
}

async function buildCustomerPeriodTotalRows(run, dept, period, metric) {
  if (dept.source !== 'guanbao') return [];
  const where = periodWhere(period, 'report_month');
  const metricFilter = metric === '成本'
    ? "level1_subject LIKE '%律师成本%'"
    : "level1_subject LIKE '%含税收入%'";
  const rows = await run(
    `SELECT customer_name_norm AS customer, SUM(amount) AS value
     FROM mgmt_dwd_management_report_monthly
     WHERE dept_analysis = ?
       AND metric_kind='amount'
       AND is_summary_row=0
       AND customer_name_norm IS NOT NULL
       AND customer_name_norm <> ''
       AND ${metricFilter}
       AND ${where.sql}
     GROUP BY customer_name_norm
     ORDER BY value DESC`,
    [dept.lookup, ...where.params]
  );
  return rows.map((row) => ({
    客户名称: row.customer,
    [metric]: num(row.value),
  }));
}

function shiftPeriodOneYear(period, deltaYears = -1) {
  return {
    year: (period.periods?.[0]?.year || period.year) + deltaYears,
    months: [...(period.months || [])],
    periods: (period.periods || []).map((p) => ({ year: p.year + deltaYears, month: p.month })),
    label: (period.label || '').replace(/20\d{2}/, (year) => String(Number(year) + deltaYears)),
  };
}

function parseComparisonPeriods(question) {
  const q = normalizeQuestion(question);
  let m = q.match(/(20\d{2})年(\d{1,2})(?:月|月份)?(?:到|至|-|~)(\d{1,2})(?:月|月份)?.*?(?:与|和|跟|对比|相比).*(20\d{2})年(\d{1,2})(?:月|月份)?(?:到|至|-|~)(\d{1,2})(?:月|月份)?/);
  if (m) {
    const currentYear = Number(m[1]);
    const currentStartMonth = Number(m[2]);
    const currentEndMonth = Number(m[3]);
    const compareYear = Number(m[4]);
    const compareStartMonth = Number(m[5]);
    const compareEndMonth = Number(m[6]);
    const currentPeriods = buildPeriods(currentYear, currentStartMonth, currentYear, currentEndMonth);
    const comparePeriods = buildPeriods(compareYear, compareStartMonth, compareYear, compareEndMonth);
    return {
      current: {
        year: currentYear,
        months: currentPeriods.map((item) => item.month),
        periods: currentPeriods,
        label: `${currentYear}年${currentStartMonth}月-${currentEndMonth}月`,
      },
      compare: {
        year: compareYear,
        months: comparePeriods.map((item) => item.month),
        periods: comparePeriods,
        label: `${compareYear}年${compareStartMonth}月-${compareEndMonth}月`,
      },
    };
  }

  m = q.match(/(20\d{2})年(\d{1,2})(?:月|月份).*?(?:与|和|对比|相比).*?(20\d{2})年(\d{1,2})(?:月|月份)/);
  if (m) {
    return {
      current: { year: Number(m[1]), months: [Number(m[2])], periods: [{ year: Number(m[1]), month: Number(m[2]) }], label: `${m[1]}年${m[2]}月` },
      compare: { year: Number(m[3]), months: [Number(m[4])], periods: [{ year: Number(m[3]), month: Number(m[4]) }], label: `${m[3]}年${m[4]}月` },
    };
  }

  m = q.match(/(20\d{2})Q([1-4]).*?(?:与|和|对比|相比).*?(20\d{2})Q([1-4])/i);
  if (m) {
    const quarterMonths = (n) => [n * 3 - 2, n * 3 - 1, n * 3];
    return {
      current: { year: Number(m[1]), months: quarterMonths(Number(m[2])), periods: quarterMonths(Number(m[2])).map((month) => ({ year: Number(m[1]), month })), label: `${m[1]}Q${m[2]}` },
      compare: { year: Number(m[3]), months: quarterMonths(Number(m[4])), periods: quarterMonths(Number(m[4])).map((month) => ({ year: Number(m[3]), month })), label: `${m[3]}Q${m[4]}` },
    };
  }

  const current = parsePeriod(question);
  if (/去年|上年|同期/.test(q)) {
    return { current, compare: shiftPeriodOneYear(current, -1) };
  }
  return null;
}

function computeMetricDiff(metric, current, compare) {
  if (current === null || current === undefined || compare === null || compare === undefined) return null;
  return current - compare;
}

async function buildReceivableSummary(run, targetDept, period, question) {
  const firstPeriod = period.periods?.[0];
  if (!firstPeriod) return null;

  if (/财报/.test(String(question || '')) && targetDept.source === 'caibao') {
    const rows = await run(
      `SELECT SUM(amount) AS value
       FROM mgmt_dwd_financial_statement
       WHERE company_short_name = ?
         AND statement_type='资产负债表'
         AND YEAR(report_month)=?
         AND MONTH(report_month)=?
         AND account_item LIKE '%应收账款%'`,
      [targetDept.lookup, firstPeriod.year, firstPeriod.month]
    );
    return num(rows?.[0]?.value);
  }

  const rows = await run(
    `SELECT SUM(receivable_amount) AS value
     FROM mgmt_dwd_accounts_receivable_detail
     WHERE YEAR(snapshot_month)=?
       AND MONTH(snapshot_month)=?
       AND (
         revenue_entity = ?
         OR department = ?
         OR original_department = ?
       )`,
    [firstPeriod.year, firstPeriod.month, targetDept.lookup, targetDept.lookup, targetDept.lookup]
  );
  return num(rows?.[0]?.value);
}

export async function computeDeterministicAnalysis(question, db) {
  const intent = detectDeterministicIntent(question);
  if (!intent.isDeterministic) return { success: false, error: intent.reason };
  if (intent.kind === 'matrix') return computeMatrix(question, db);

  const totalLabel = /年度总计/.test(String(question || '')) ? '年度总计' : '总计';

  return withRunner(db, async (run) => {
    if (intent.kind === 'period-compare') {
      const targetDept = DEPTS.find((dept) => dept.label === intent.matchedDepts[0]);
      if (!targetDept) return { success: false, error: 'unsupported department' };
      const comparison = parseComparisonPeriods(question);
      if (!comparison) return { success: false, error: 'comparison-period-not-recognized' };
      const currentSummary = await summarizeDept(run, targetDept, comparison.current);
      const compareSummary = await summarizeDept(run, targetDept, comparison.compare);
      const rows = intent.matchedMetrics.map((metric) => {
        const currentValue = currentSummary[metric] ?? null;
        const compareValue = compareSummary[metric] ?? null;
        const diffValue = computeMetricDiff(metric, currentValue, compareValue);
        return {
          指标: metric,
          [comparison.current.label]: formatMetricValue(metric, currentValue, { forTable: true }),
          [comparison.compare.label]: formatMetricValue(metric, compareValue, { forTable: true }),
          差值: formatMetricDiffValue(metric, diffValue),
        };
      });
      const columns = rows.length ? Object.keys(rows[0]).map((key) => ({ key, label: key })) : [];
      return {
        success: true,
        type: 'table',
        question,
        rows,
        columns,
        row_count: rows.length,
        chart: { type: 'table', label: `${targetDept.label} ${comparison.current.label} vs ${comparison.compare.label}` },
        display: { tableOnly: true, needChart: false },
        analysis: {
          summary: `${targetDept.label} ${comparison.current.label} 与 ${comparison.compare.label} 的对比已生成（${rows.length}项指标，含差值）。`,
          trends: [],
          anomalies: [],
          suggestions: [],
        },
        source: 'deterministic-engine',
        sql: '[确定性查询计划器]',
        time_ms: 0,
      };
    }

    if (intent.kind === 'period-compare-monthly') {
      const targetDept = DEPTS.find((dept) => dept.label === intent.matchedDepts[0]);
      if (!targetDept) return { success: false, error: 'unsupported department' };
      const comparison = parseComparisonPeriods(question);
      if (!comparison) return { success: false, error: 'comparison-period-not-recognized' };

      const rows = [];
      for (const metric of intent.matchedMetrics) {
        const row = { 指标: metric };
        const pairCount = Math.min(comparison.current.periods.length, comparison.compare.periods.length);
        for (let i = 0; i < pairCount; i += 1) {
          const currentBucket = comparison.current.periods[i];
          const compareBucket = comparison.compare.periods[i];
          const currentPeriod = { year: currentBucket.year, months: [currentBucket.month], periods: [currentBucket], label: periodKey(currentBucket) };
          const comparePeriod = { year: compareBucket.year, months: [compareBucket.month], periods: [compareBucket], label: periodKey(compareBucket) };
          const currentSummary = await summarizeDept(run, targetDept, currentPeriod);
          const compareSummary = await summarizeDept(run, targetDept, comparePeriod);
          const currentValue = currentSummary[metric] ?? null;
          const compareValue = compareSummary[metric] ?? null;
          row[currentPeriod.label] = formatMetricValue(metric, currentValue, { forTable: true });
          row[comparePeriod.label] = formatMetricValue(metric, compareValue, { forTable: true });
          row[`${currentPeriod.label}差值`] = formatMetricDiffValue(metric, computeMetricDiff(metric, currentValue, compareValue));
        }
        rows.push(row);
      }

      const columns = rows.length ? Object.keys(rows[0]).map((key) => ({ key, label: key })) : [];
      return {
        success: true,
        type: 'table',
        question,
        rows,
        columns,
        row_count: rows.length,
        chart: { type: 'table', label: `${targetDept.label} ${comparison.current.label} monthly compare` },
        display: { tableOnly: true, needChart: false },
        analysis: {
          summary: `${targetDept.label} ${comparison.current.label} 与 ${comparison.compare.label} 的逐月对比已生成（${rows.length}项指标）。`,
          trends: [],
          anomalies: [],
          suggestions: [],
        },
        source: 'deterministic-engine',
        sql: '[确定性查询计划器]',
        time_ms: 0,
      };
    }

    if (intent.kind === 'receivable-summary') {
      const targetDept = DEPTS.find((dept) => dept.label === intent.matchedDepts[0]);
      if (!targetDept) return { success: false, error: 'unsupported department' };
      const period = await resolvePeriod(run, question, targetDept);
      const receivable = await buildReceivableSummary(run, targetDept, period, question);
      const rows = [{ 部门: targetDept.label, 应收账款: formatMetricValue('应收账款', receivable, { forTable: true }) }];
      const columns = rows.length ? Object.keys(rows[0]).map((key) => ({ key, label: key })) : [];
      return {
        success: true,
        type: 'table',
        question,
        rows,
        columns,
        row_count: rows.length,
        chart: { type: 'table', label: `${targetDept.label} ${period.label} 应收账款` },
        display: { tableOnly: true, needChart: false },
        analysis: {
          summary: `${targetDept.label} ${period.label} 的应收账款结果已生成。`,
          trends: [],
          anomalies: [],
          suggestions: [],
        },
        source: 'deterministic-engine',
        sql: '[确定性查询计划器]',
        time_ms: 0,
      };
    }

    if (intent.kind === 'customer-period-total') {
      const metrics = intent.matchedMetrics;
      const metric = metrics[0];
      const targetDept = DEPTS.find((dept) => dept.label === intent.matchedDepts[0]);
      if (!targetDept) return { success: false, error: 'unsupported department' };
      const period = await resolvePeriod(run, question, targetDept);
      const rows = await buildCustomerPeriodTotalRows(run, targetDept, period, metric);
      const columns = rows.length ? Object.keys(rows[0]).map((key) => ({ key, label: key })) : [
        { key: '客户名称', label: '客户名称' },
        ...metrics.map((metric) => ({ key: metric, label: metric })),
      ];
      return {
        success: true,
        type: 'bar',
        question,
        rows,
        columns,
        row_count: rows.length,
        chart: { type: 'bar', label: `${targetDept.label} ${period.label} 所有客户${metric}总额` },
        display: { tableOnly: false, needChart: true },
        analysis: {
          summary: `${targetDept.label} ${period.label} 所有客户${metric}总额已生成（${rows.length}个客户，按区间合计）。`,
          trends: [],
          anomalies: [],
          suggestions: [],
        },
        source: 'deterministic-engine',
        sql: '[确定性查询计划器]',
        time_ms: 0,
      };
    }

    if (intent.kind === 'monthly-trend') {
      const metrics = intent.matchedMetrics;
      const metric = metrics[0];
      const targetDepts = intent.matchedDepts.map((label) => DEPTS.find((dept) => dept.label === label)).filter(Boolean);
      const period = await resolvePeriod(run, question, targetDepts[0] || null);
      const rows = [];
      for (const dept of targetDepts) {
        for (const bucket of period.periods) {
          const bucketPeriod = {
            year: bucket.year,
            months: [bucket.month],
            periods: [bucket],
            label: periodKey(bucket),
          };
          const summary = await summarizeDept(run, dept, bucketPeriod);
          const row = { 部门: dept.label, 月份: periodKey(bucket) };
          for (const metric of metrics) row[metric] = formatMetricValue(metric, summary[metric], { forTable: true });
          rows.push(row);
        }
      }
      const columns = rows.length ? Object.keys(rows[0]).map((key) => ({ key, label: key })) : [
        { key: '部门', label: '部门' },
        { key: '月份', label: '月份' },
        { key: metric, label: metric },
      ];
      return {
        success: true,
        type: 'line',
        question,
        rows,
        columns,
        row_count: rows.length,
        chart: { type: 'line', label: `${intent.matchedDepts.join('、')} ${period.label}${metric}趋势` },
        display: { tableOnly: false, needChart: true },
        analysis: {
          summary: `${intent.matchedDepts.join('、')} ${period.label} ${metric}趋势已生成（${rows.length}行）。`,
          trends: [],
          anomalies: [],
          suggestions: [],
        },
        source: 'deterministic-engine',
        sql: '[确定性查询计划器]',
        time_ms: 0,
      };
    }

    if (intent.kind === 'customer-monthly-trend') {
      const metric = intent.matchedMetrics[0];
      const targetDept = DEPTS.find((dept) => dept.label === intent.matchedDepts[0]);
      if (!targetDept) return { success: false, error: 'unsupported department' };
      const period = await resolvePeriod(run, question, targetDept);
      const rows = await buildCustomerMonthlyTrendRows(run, targetDept, period, metric);
      const columns = rows.length ? Object.keys(rows[0]).map((key) => ({ key, label: key })) : [
        { key: '客户名称', label: '客户名称' },
        { key: '月份', label: '月份' },
        { key: metric, label: metric },
      ];
      return {
        success: true,
        type: 'line',
        question,
        rows,
        columns,
        row_count: rows.length,
        chart: { type: 'line', label: `${targetDept.label} ${period.label} 所有客户${metric}趋势` },
        display: { tableOnly: false, needChart: true },
        analysis: {
          summary: `${targetDept.label} ${period.label} 所有客户${metric}趋势已生成（${rows.length}行）。`,
          trends: [],
          anomalies: [],
          suggestions: [],
        },
        source: 'deterministic-engine',
        sql: '[确定性查询计划器]',
        time_ms: 0,
      };
    }

    const targetDept = DEPTS.find((dept) => dept.label === intent.matchedDepts[0]);
    if (!targetDept) return { success: false, error: 'unsupported department' };
    const period = await resolvePeriod(run, question, targetDept);
    const metrics = intent.matchedMetrics;
    const rows = [];

    if (intent.kind === 'metric-summary') {
      const summary = await summarizeDept(run, targetDept, period);
      const row = { 部门: targetDept.label };
      for (const metric of metrics) row[metric] = formatMetricValue(metric, summary[metric], { forTable: true });
      rows.push(row);
    } else {
      const parts = targetDept.source === 'guanbao'
        ? await queryGuanbaoMonthlyParts(run, targetDept.lookup, period)
        : await queryCaibaoMonthlyParts(run, targetDept.lookup, period);
      const readMetric = (metric, payload) => (
        targetDept.source === 'guanbao'
          ? metricFromGuanbaoParts(metric, payload)
          : metricFromCaibaoParts(metric, payload)
      );
      if (intent.kind === 'month-metric-rows') {
        for (const bucket of period.periods) {
          const key = periodKey(bucket);
          const row = { 月份: key };
          for (const metric of metrics) row[metric] = formatMetricValue(metric, readMetric(metric, parts.byMonth.get(key)), { forTable: true });
          rows.push(row);
        }
      } else {
        for (const metric of metrics) {
          const row = { 指标: metric };
          for (const bucket of period.periods) {
            const key = periodKey(bucket);
            row[key] = formatMetricValue(metric, readMetric(metric, parts.byMonth.get(key)), { forTable: true });
          }
          if (wantsTotalColumn(question)) row[totalLabel] = formatMetricValue(metric, readMetric(metric, parts.total), { forTable: true });
          rows.push(row);
        }
      }
    }

    const columns = rows.length ? Object.keys(rows[0]).map((key) => ({ key, label: key })) : [];
    return {
      success: true,
      type: intent.kind,
      question,
      rows,
      columns,
      row_count: rows.length,
      chart: { type: 'table', label: `${targetDept.label} ${period.label} 月份指标表` },
      display: { tableOnly: true, needChart: false },
      analysis: {
        summary: `${targetDept.label} ${period.label} 月份指标表已生成（${rows.length}行）。`,
        trends: [],
        anomalies: [],
        suggestions: [],
      },
      source: 'deterministic-engine',
      sql: '[确定性查询计划器]',
      time_ms: 0,
    };
  });
}

export async function computeMatrix(question, db) {
  const intent = detectMatrixIntent(question);
  if (!intent.isMatrix) return { success: false, error: 'not-matrix' };
  const metrics = intent.matchedMetrics;
  const depts = intent.matchedDepts.map((label) => DEPTS.find((dept) => dept.label === label)).filter(Boolean);

  return withRunner(db, async (run) => {
    const period = await resolvePeriod(run, question, depts[0] || null);
    const summaryByDept = new Map();
    for (const dept of depts) summaryByDept.set(dept.label, await summarizeDept(run, dept, period));

    const rows = metrics.map((metric) => {
      const row = { 指标: metric };
      for (const dept of depts) row[dept.label] = formatMetricValue(metric, summaryByDept.get(dept.label)?.[metric], { forTable: true });
      return row;
    });

    const columns = [{ key: '指标', label: '指标' }, ...depts.map((dept) => ({ key: dept.label, label: dept.label }))];
    return {
      success: true,
      type: 'matrix',
      question,
      rows,
      columns,
      row_count: rows.length,
      chart: { type: 'table', label: `${period.label} 经营分析矩阵` },
      display: { tableOnly: true, needChart: false },
      analysis: {
        summary: `${period.label} 经营分析矩阵已生成（${depts.length}个部门，${metrics.length}个指标）。`,
        trends: [],
        anomalies: [],
        suggestions: [],
      },
      source: 'matrix-engine',
      sql: '[矩阵确定性查询]',
      time_ms: 0,
    };
  });
}

export default {
  DEPTS,
  METRIC_KEYWORDS,
  detectMatrixIntent,
  detectDeterministicIntent,
  computeMatrix,
  computeDeterministicAnalysis,
  parsePeriod,
};
