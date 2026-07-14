function normalizeText(text = '') {
  return String(text || '').replace(/\s+/g, '');
}

export const DEPARTMENT_REGISTRY = [
  { key: '金融事业部', source: 'guanbao', aliases: ['金融', '金融业务'] },
  { key: '阿里事业部', source: 'guanbao', aliases: ['阿里'] },
  { key: '内容平台事业部', source: 'guanbao', aliases: ['内容平台', '内容平台业务'] },
  { key: '本地生活事业部', source: 'guanbao', aliases: ['本地生活'] },
  { key: '京东事业部', source: 'guanbao', aliases: ['京东'] },
  { key: '知识产权事业部', source: 'guanbao', aliases: ['知识产权业务部', '知识产权'] },
  { key: '大湾战区', source: 'guanbao', aliases: ['大湾区', '大湾'] },
  { key: '解决方案部', source: 'guanbao', aliases: ['解决方案'] },
  { key: '法羽', source: 'guanbao', aliases: ['保险事业部', '诉责险业务部'] },
  { key: '炫法', source: 'guanbao', aliases: ['增值业务部'] },
  { key: '跃迁', source: 'guanbao', aliases: ['金融事业二部', '金融事业部二部'] },
  { key: '宝单侠', source: 'caibao', aliases: [] },
  { key: '品维', source: 'caibao', aliases: [] },
  { key: '亿中达', source: 'caibao', aliases: [] },
  { key: '星法云', source: 'caibao', aliases: [] },
  { key: '烨律通', source: 'caibao', aliases: [] },
  { key: '律创数科', source: 'caibao', aliases: [] },
  { key: '百信诚', source: 'caibao', aliases: [] },
  { key: '贵州律通', source: 'caibao', aliases: [] },
  { key: '公法', source: 'caibao', aliases: [] },
];

export const METRIC_REGISTRY = [
  {
    metric_code: 'tax_income',
    metric_name: '含税收入',
    aliases: ['含税收入'],
    type: 'amount',
    formula: 'SUM(amount)',
    source_table: 'mgmt_dwd_management_report_monthly',
    source_field: 'amount',
    parent_metric: null,
    children_metrics: [],
    source_subjects: ['含税收入'],
    order: 9,
  },
  {
    metric_code: 'sales_amount',
    metric_name: '销售额',
    aliases: ['销售额', '收入', '主营业务收入', '营业收入', '营收'],
    type: 'amount',
    formula: 'SUM(amount)',
    source_table: 'management_reports',
    source_field: 'value',
    parent_metric: null,
    children_metrics: [],
    source_subjects: ['含税收入'],
    order: 10,
  },
  {
    metric_code: 'cost',
    metric_name: '成本',
    aliases: ['成本', '主营业务成本'],
    type: 'amount',
    formula: 'SUM(cost)',
    source_table: 'management_reports',
    source_field: 'value',
    parent_metric: null,
    children_metrics: ['lawyer_cost', 'operation_cost', 'human_cost'],
    source_subjects: ['主营业务成本'],
    order: 20,
  },
  {
    metric_code: 'lawyer_cost',
    metric_name: '律师成本',
    aliases: ['律师成本', '律师费', '法律服务成本'],
    type: 'amount',
    formula: 'SUM(lawyer_cost)',
    source_table: 'management_reports',
    source_field: 'value',
    parent_metric: 'cost',
    children_metrics: [],
    source_subjects: ['律师成本'],
    order: 21,
  },
  {
    metric_code: 'operation_cost',
    metric_name: '运营成本',
    aliases: ['运营成本'],
    type: 'amount',
    formula: 'SUM(operation_cost)',
    source_table: 'management_reports',
    source_field: 'value',
    parent_metric: 'cost',
    children_metrics: [],
    source_subjects: ['运营成本'],
    order: 40,
  },
  {
    metric_code: 'human_cost',
    metric_name: '人工成本',
    aliases: ['人工成本', '人力成本'],
    type: 'amount',
    formula: 'SUM(human_cost)',
    source_table: 'management_reports',
    source_field: 'value',
    parent_metric: 'cost',
    children_metrics: [],
    source_subjects: ['人力成本'],
    order: 41,
  },
  {
    metric_code: 'gross_profit',
    metric_name: '毛利',
    aliases: ['毛利', '毛利润'],
    type: 'amount',
    formula: 'sales_amount - cost',
    source_table: 'derived',
    source_field: null,
    parent_metric: null,
    children_metrics: [],
    source_subjects: [],
    order: 30,
  },
  {
    metric_code: 'gross_profit_rate',
    metric_name: '毛利率',
    aliases: ['毛利率'],
    type: 'percentage',
    formula: '(sales_amount - cost) / sales_amount',
    source_table: 'derived',
    source_field: null,
    parent_metric: 'gross_profit',
    children_metrics: [],
    source_subjects: ['毛利率'],
    order: 40,
  },
  {
    metric_code: 'management_sale_expense',
    metric_name: '管理销售费用',
    aliases: ['管理销售费用', '管理&销售费用', '管理和销售费用', '管理费用', '销售费用'],
    type: 'amount',
    formula: 'SUM(management_expense + sales_expense)',
    source_table: 'management_reports',
    source_field: 'value',
    parent_metric: null,
    children_metrics: [],
    source_subjects: ['管理费用', '销售费用'],
    order: 50,
  },
  {
    metric_code: 'net_profit',
    metric_name: '净利润',
    aliases: ['净利润', '净利', '业务利润'],
    type: 'amount',
    formula: 'gross_profit - operation_cost - management_sale_expense',
    source_table: 'derived',
    source_field: null,
    parent_metric: null,
    children_metrics: [],
    source_subjects: ['业务利润'],
    order: 60,
  },
  {
    metric_code: 'net_profit_rate',
    metric_name: '净利润率',
    aliases: ['净利润率', '净利率', '业务利润率'],
    type: 'percentage',
    formula: 'net_profit / sales_amount',
    source_table: 'derived',
    source_field: null,
    parent_metric: 'net_profit',
    children_metrics: [],
    source_subjects: ['业务利润率'],
    order: 70,
  },
  {
    metric_code: 'top5_customer_income_ratio',
    metric_name: '前五大客户收入占比',
    aliases: ['前五大客户收入占比', '前五大客户占比', 'top5客户收入占比'],
    type: 'percentage',
    formula: 'top5_customer_income / sales_amount',
    source_table: 'derived',
    source_field: null,
    parent_metric: null,
    children_metrics: [],
    source_subjects: [],
    order: 80,
  },
  {
    metric_code: 'capital_turnover_ratio',
    metric_name: '资金周转率',
    aliases: ['资金周转率', '资产周转率', '总资产周转率'],
    type: 'value',
    formula: 'sales_amount / occupied_capital',
    source_table: 'derived',
    source_field: null,
    parent_metric: null,
    children_metrics: [],
    source_subjects: [],
    order: 90,
  },
  {
    metric_code: 'occupied_capital',
    metric_name: '占用资金',
    aliases: ['占用资金'],
    type: 'amount',
    formula: 'receivable_end - payable_end - payroll_payable_end',
    source_table: 'derived',
    source_field: null,
    parent_metric: null,
    children_metrics: [],
    source_subjects: [],
    order: 100,
  },
  {
    metric_code: 'receivable_amount',
    metric_name: '应收账款',
    aliases: ['应收账款总额', '应收账款余额', '应收账款'],
    type: 'amount',
    formula: 'SUM(receivable_amount)',
    source_table: 'mgmt_dwd_accounts_receivable_detail',
    source_field: 'receivable_amount',
    parent_metric: null,
    children_metrics: [],
    source_subjects: [],
    order: 110,
  },
];

const METRIC_PHYSICAL_SPECS = {
  tax_income: {
    storageMode: 'subject_row',
    sourceTable: 'mgmt_dwd_management_report_monthly',
    physicalColumn: null,
    valueColumn: 'amount',
    subjectColumn: 'level1_subject',
    subjectValues: ['含税收入'],
    fixedFilters: { metric_kind: 'amount', is_summary_row: 1 },
    aggregation: 'sum',
  },
  sales_amount: {
    storageMode: 'subject_row',
    sourceTable: 'management_reports',
    physicalColumn: null,
    valueColumn: 'value',
    subjectColumn: 'category',
    subjectValues: ['销售额', '收入', '主营业务收入', '营业收入'],
    fixedFilters: {},
    aggregation: 'sum',
  },
  cost: {
    storageMode: 'subject_row',
    sourceTable: 'management_reports',
    physicalColumn: null,
    valueColumn: 'value',
    subjectColumn: 'category',
    subjectValues: ['成本', '主营业务成本'],
    fixedFilters: {},
    aggregation: 'sum',
  },
  lawyer_cost: {
    storageMode: 'subject_row',
    sourceTable: 'management_reports',
    physicalColumn: null,
    valueColumn: 'value',
    subjectColumn: 'category',
    subjectValues: ['律师成本', '律师费', '法律服务成本'],
    fixedFilters: {},
    aggregation: 'sum',
  },
  operation_cost: {
    storageMode: 'subject_row',
    sourceTable: 'management_reports',
    physicalColumn: null,
    valueColumn: 'value',
    subjectColumn: 'category',
    subjectValues: ['运营成本'],
    fixedFilters: {},
    aggregation: 'sum',
  },
  management_sale_expense: {
    storageMode: 'subject_row',
    sourceTable: 'management_reports',
    physicalColumn: null,
    valueColumn: 'value',
    subjectColumn: 'category',
    subjectValues: ['管理销售费用', '管理费用', '销售费用'],
    fixedFilters: {},
    aggregation: 'sum',
  },
  gross_profit_rate: {
    storageMode: 'formula',
    sourceTable: 'derived',
    physicalColumn: null,
    valueColumn: null,
    subjectColumn: null,
    subjectValues: [],
    fixedFilters: {},
    aggregation: 'derived',
  },
  net_profit_rate: {
    storageMode: 'formula',
    sourceTable: 'derived',
    physicalColumn: null,
    valueColumn: null,
    subjectColumn: null,
    subjectValues: [],
    fixedFilters: {},
    aggregation: 'derived',
  },
  receivable_amount: {
    storageMode: 'physical_column',
    sourceTable: 'mgmt_dwd_accounts_receivable_detail',
    physicalColumn: 'receivable_amount',
    valueColumn: 'receivable_amount',
    subjectColumn: null,
    subjectValues: [],
    fixedFilters: {},
    aggregation: 'sum',
  },
};

export const UNSUPPORTED_METRICS = {
  应付职工薪酬: '当前主查询链路没有稳定映射，请补充具体来源表或科目口径',
  前五大客户名单: '当前仅支持占比，不支持稳定返回完整客户名单',
};

function firstMatch(text, aliases = []) {
  let best = null;
  for (const alias of aliases) {
    const normalizedAlias = normalizeText(alias);
    const index = text.indexOf(normalizedAlias);
    if (index < 0) continue;
    const nextChar = text[index + normalizedAlias.length] || '';
    if ((normalizedAlias === '毛利' || normalizedAlias === '毛利润') && nextChar === '率') continue;
    if ((normalizedAlias === '净利润' || normalizedAlias === '净利' || normalizedAlias === '业务利润') && nextChar === '率') continue;
      if (!best || normalizedAlias.length > best.alias.length || (normalizedAlias.length === best.alias.length && index < best.index)) {
        best = { index, alias: normalizedAlias };
      }
  }
  return best;
}

export function getDepartmentCatalog() {
  return DEPARTMENT_REGISTRY.map((dept, index) => {
    const next = { ...dept, lookup: dept.lookup || dept.key, aliases: [...dept.aliases] };
    if (index === 9 && next.source === 'guanbao') {
      next.key = '\u70c1\u6cd5';
      next.lookup = '\u70ab\u6cd5';
      next.aliases = Array.from(new Set([...next.aliases, '\u70ab\u6cd5', '\u589e\u503c\u4e1a\u52a1\u90e8']));
    }
    return next;
  });
}

export function getMetricCatalog() {
  return METRIC_REGISTRY.map((metric) => ({
    ...metric,
    aliases: [...metric.aliases],
    children_metrics: [...metric.children_metrics],
    ...(METRIC_PHYSICAL_SPECS[metric.metric_code] || {}),
  }));
}

export function getMetricByCode(metricCode) {
  return getMetricCatalog().find((metric) => metric.metric_code === metricCode) || null;
}

export function getMetricByName(metricName) {
  const normalized = normalizeText(metricName);
  return getMetricCatalog().find((metric) =>
    normalizeText(metric.metric_name) === normalized
    || metric.aliases.some((alias) => normalizeText(alias) === normalized)
  ) || null;
}

export function getMetricSpec(metricLike) {
  const metric = getMetricByCode(metricLike) || getMetricByName(metricLike);
  if (!metric) return null;
  return {
    key: metric.metric_name,
    code: metric.metric_code,
    label: metric.metric_name,
    aliases: [...metric.aliases],
    valueType: metric.type === 'percentage' ? 'percent' : metric.type,
    derived: metric.source_table === 'derived',
    order: metric.order,
    parentMetric: metric.parent_metric,
    childrenMetrics: [...metric.children_metrics],
    formula: metric.formula,
    sourceTable: metric.source_table,
    sourceField: metric.source_field,
    storageMode: metric.storageMode || null,
    physicalColumn: metric.physicalColumn || null,
    valueColumn: metric.valueColumn || null,
    subjectColumn: metric.subjectColumn || null,
    subjectValues: [...(metric.subjectValues || [])],
    fixedFilters: { ...(metric.fixedFilters || {}) },
    aggregation: metric.aggregation || null,
  };
}

export function getMetricPhysicalDefinition(metricLike) {
  const metric = getMetricByCode(metricLike) || getMetricByName(metricLike);
  if (!metric) return null;
  return {
    metricCode: metric.metric_code,
    metricName: metric.metric_name,
    aliases: [...metric.aliases],
    metricType: metric.type,
    storageMode: metric.storageMode || null,
    sourceTable: metric.sourceTable || metric.source_table || null,
    physicalColumn: metric.physicalColumn || null,
    valueColumn: metric.valueColumn || metric.source_field || null,
    subjectColumn: metric.subjectColumn || null,
    subjectValues: [...(metric.subjectValues || metric.source_subjects || [])],
    fixedFilters: { ...(metric.fixedFilters || {}) },
    formula: metric.formula || null,
    aggregation: metric.aggregation || null,
  };
}

export function metricSort(metrics = []) {
  return [...metrics].sort((a, b) => {
    const metricA = getMetricByName(a) || getMetricByCode(a);
    const metricB = getMetricByName(b) || getMetricByCode(b);
    return (metricA?.order || 999) - (metricB?.order || 999);
  });
}

export function resolveDepartmentCandidates(question) {
  const q = normalizeText(question);
  const hits = [];
  for (const dept of getDepartmentCatalog()) {
    const aliases = [dept.key, ...dept.aliases];
    const match = firstMatch(q, aliases);
    if (match) hits.push({ ...dept, index: match.index, alias: match.alias });
  }
  return hits.sort((a, b) => a.index - b.index);
}

export function resolvePreferredDepartment(question) {
  const q = normalizeText(question);
  const patterns = [
    /需要的是(.+?)(?:的数据|这个部门|部门|事业部|战区|公司)/,
    /(?:只要|只看|只查|仅查询)(.+?)(?:的数据|这个部门|部门|事业部|战区|公司)?/,
    /对(.+?)进行分析/,
  ];
  for (const pattern of patterns) {
    const match = q.match(pattern);
    if (!match) continue;
    const winner = resolveDepartmentCandidates(match[1])[0];
    if (winner) return winner;
  }
  return null;
}

export function resolveDepartments(question) {
  const preferred = resolvePreferredDepartment(question);
  if (preferred) return [preferred];
  return resolveDepartmentCandidates(question);
}

export function resolveMetrics(question) {
  const q = normalizeText(question);
  const hits = [];
  for (const metric of METRIC_REGISTRY) {
    const aliases = [metric.metric_name, ...metric.aliases];
    const match = firstMatch(q, aliases);
    if (match) {
      hits.push({
        ...metric,
        key: metric.metric_name,
        code: metric.metric_code,
        index: match.index,
        alias: match.alias,
        end: match.index + match.alias.length,
      });
    }
  }

  return hits
    .sort((a, b) => a.index - b.index || b.alias.length - a.alias.length || a.order - b.order)
    .filter((item, index, arr) => {
      if (arr.findIndex((x) => x.metric_code === item.metric_code) !== index) return false;
      return !arr.some((other) => (
        other !== item
        && other.index <= item.index
        && other.end >= item.end
        && other.alias.length > item.alias.length
      ));
    });
}

export function resolveMetricSpecs(question) {
  return resolveMetrics(question).map((metric) => getMetricSpec(metric.metric_code)).filter(Boolean);
}

export function inferAggregationMode(question) {
  const q = normalizeText(question);
  const totalHints = /(总的|总额|合起来|累计|汇总|合计|季度总的|季度总额|三个月的总和|三个月总的)/;
  const monthlyHints = /(每个月|逐月|按月|月度明细|月度趋势|月份为列|月份为横轴|列表头是月份|列头是月份|行表头是月份|近\d+个月)/;
  const negatedMonthlyHints = /(不是每个月|不要拆成每个月|不是分成\d+个月份|不是按月|不要按月|不要逐月|不要月度明细)/;
  if (negatedMonthlyHints.test(q) && totalHints.test(q)) return 'period-total';
  if (totalHints.test(q) && !monthlyHints.test(q)) return 'period-total';
  if (negatedMonthlyHints.test(q)) return 'period-total';
  if (monthlyHints.test(q)) return 'monthly';
  return 'auto';
}

export function inferDisplayIntent(question) {
  const q = normalizeText(question);
  const chartNegationHints = /(不需要图|不要图|无需图|只要表|只生成表|不生成图表)/;
  const chartPositiveHints = /(图|图表|趋势图|柱状图|折线图|饼图|可视化)/;
  const needChart = chartPositiveHints.test(q) && !chartNegationHints.test(q);
  const tableOnly = chartNegationHints.test(q);
  return {
    needChart,
    tableOnly,
  };
}

export function retrieveMetricKnowledge(metricLikes = []) {
  return metricLikes.map((metricLike) => getMetricByCode(metricLike) || getMetricByName(metricLike)).filter(Boolean);
}

export function retrieveDepartmentKnowledge(question) {
  return resolveDepartments(question).map((dept) => ({
    key: dept.key,
    source: dept.source,
    alias: dept.alias,
    lookup: dept.lookup || dept.key,
  }));
}

export function retrieveKnowledge(question, queryPlan = null) {
  const metrics = queryPlan?.metrics?.length
    ? retrieveMetricKnowledge(queryPlan.metrics)
    : resolveMetrics(question).map((metric) => getMetricByCode(metric.metric_code)).filter(Boolean);
  const departments = queryPlan?.scope?.departments?.length
    ? queryPlan.scope.departments.map((key) => {
        const hit = getDepartmentCatalog().find((dept) => dept.key === key);
        return {
          key,
          source: hit?.source || null,
          aliases: hit?.aliases || [],
          lookup: hit?.lookup || key,
        };
      })
    : retrieveDepartmentKnowledge(question);

  return {
    metrics,
    departments,
    formulas: metrics.filter((metric) => metric.formula).map((metric) => ({
      metric: metric.metric_name,
      code: metric.metric_code,
      formula: metric.formula,
    })),
  };
}

export function getUnsupportedIndicators(question) {
  const q = String(question || '');
  const found = [];
  for (const [indicator, reason] of Object.entries(UNSUPPORTED_METRICS)) {
    if (q.includes(indicator)) found.push(`${indicator}(${reason})`);
  }
  return found;
}

export function getSemanticModel() {
  return {
    departments: getDepartmentCatalog(),
    metrics: getMetricCatalog(),
    unsupported: { ...UNSUPPORTED_METRICS },
  };
}

export default {
  DEPARTMENT_REGISTRY,
  METRIC_REGISTRY,
  UNSUPPORTED_METRICS,
  getDepartmentCatalog,
  getMetricCatalog,
  getMetricByCode,
  getMetricByName,
  getMetricSpec,
  getMetricPhysicalDefinition,
  metricSort,
  resolveDepartments,
  resolveDepartmentCandidates,
  resolvePreferredDepartment,
  resolveMetrics,
  resolveMetricSpecs,
  inferAggregationMode,
  inferDisplayIntent,
  retrieveMetricKnowledge,
  retrieveDepartmentKnowledge,
  retrieveKnowledge,
  getUnsupportedIndicators,
  getSemanticModel,
};
