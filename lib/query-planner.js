import { parseVizIntent } from './viz.js';
import { detectDeterministicIntent, parsePeriod } from './matrix-engine.js';
import {
  inferAggregationMode,
  inferDisplayIntent,
  metricSort,
  resolveDepartments,
  resolveMetrics,
  resolveMetricSpecs,
} from './financial-knowledge-base.js';
import { inferAnalysisType, inferComparisonMeta, inferOutputLayout } from './output-planner.js';
import { createQueryPlan, validateQueryPlan } from './query-plan-schema.js';
import { extractRelativeMonthCount, resolveTimeGrain } from './time-grain-resolver.js';
import { validatePlanInvariants } from './plan-invariant-validator.js';

function normalizeText(text = '') {
  return String(text || '').trim();
}

function inferTimeMeta(question) {
  const raw = String(question || '');
  const parsed = parsePeriod(raw);
  const relativeMonthCount = extractRelativeMonthCount(raw);
  return {
    mode: relativeMonthCount ? 'relative-months' : parsed?.periods?.length > 1 ? 'range' : 'point',
    label: relativeMonthCount ? `近${relativeMonthCount}个月` : parsed?.label || null,
    year: parsed?.year ?? null,
    months: relativeMonthCount ? [] : (parsed?.months || []),
    periods: relativeMonthCount ? [] : (parsed?.periods || []),
    relativeMonthCount,
    explicit: /(20\d{2}年|20\d{2}-\d{1,2}|Q[1-4]|季度|近\d+个月)/i.test(raw),
  };
}

function inferDimensions(deterministicIntent, aggregationMode, outputLayout) {
  if (deterministicIntent?.kind === 'month-metric-table') {
    return { row: '\u6307\u6807', column: '\u6708\u4efd', value: '\u6570\u503c', comparison: aggregationMode };
  }
  if (deterministicIntent?.kind === 'month-metric-rows') {
    return { row: '\u6708\u4efd', column: '\u6307\u6807', value: '\u6570\u503c', comparison: aggregationMode };
  }
  if (deterministicIntent?.kind === 'monthly-trend') {
    return { row: null, column: '\u6708\u4efd', series: '\u90e8\u95e8', value: '\u6570\u503c', comparison: aggregationMode };
  }
  return {
    row: outputLayout.rowDimension === 'metric' ? '\u6307\u6807' : outputLayout.rowDimension === 'time' ? '\u6708\u4efd' : null,
    column: outputLayout.columnDimension === 'period' ? '\u671f\u95f4' : outputLayout.columnDimension === 'metric' ? '\u6307\u6807' : null,
    series: outputLayout.layout === 'time_series' ? '\u6307\u6807' : null,
    value: '\u6570\u503c',
    comparison: aggregationMode,
  };
}

function normalizePeriods(periods = []) {
  return (periods || []).map((item) => {
    if (typeof item === 'string') return item;
    if (item?.year && item?.month) return `${item.year}-${String(item.month).padStart(2, '0')}`;
    return null;
  }).filter(Boolean);
}

function normalizeTimeMode(mode = 'unknown') {
  if (mode === 'relative-months') return 'relative';
  if (mode === 'range' || mode === 'point') return 'absolute';
  return mode || 'unknown';
}

function inferQuerySpec({
  departments = [],
  metricSpecs = [],
  time = {},
  comparison = {},
  outputLayout = {},
  analysisType = 'summary',
  displayHints = {},
  timeGrain = {},
} = {}) {
  const normalizedPeriods = normalizePeriods(time.periods);
  const metricItems = metricSpecs.map((metric) => ({
    code: metric.code,
    label: metric.label,
    type: metric.valueType === 'percent' ? 'percentage' : (metric.valueType || 'amount'),
    aggregation: 'sum',
    role: 'series',
  }));
  const isMetricRows = outputLayout.layout === 'metric_row_period_column';
  const impliedMetricComparisonChart =
    comparison.axis === 'metric'
    && timeGrain.grain === 'month'
    && outputLayout.chartType
    && outputLayout.chartType !== 'table';
  const needsChart = !displayHints.tableOnly && !!(
    (displayHints.needChart || impliedMetricComparisonChart)
    && outputLayout.chartType
    && outputLayout.chartType !== 'table'
  );
  const differenceMode = comparison.needDifference
    ? (metricItems.some((metric) => metric.type === 'percentage') ? 'percentage_point' : 'amount')
    : 'none';
  const dimensions = [];
  const fieldRoles = [];

  if (departments.length) {
    dimensions.push({
      code: 'department',
      label: '\u90e8\u95e8',
      role: needsChart ? 'filter_dimension' : (isMetricRows ? 'filter_dimension' : 'row_dimension'),
    });
    fieldRoles.push({ field: 'department', role: 'filter_dimension', label: '\u90e8\u95e8' });
  }

  const timeRole = needsChart ? 'x_axis' : (isMetricRows ? 'column_dimension' : 'row_dimension');
  dimensions.push({
    code: 'report_month',
    label: '\u6708\u4efd',
    role: timeRole,
  });
  fieldRoles.push(
    { field: 'report_month', role: timeRole, label: '\u6708\u4efd' },
    { field: 'period', role: timeRole, label: '\u6708\u4efd' },
    { field: '\u6708\u4efd', role: timeRole, label: '\u6708\u4efd' },
  );

  if (isMetricRows) {
    dimensions.push({
      code: 'metric',
      label: '\u6307\u6807',
      role: 'row_dimension',
    });
    fieldRoles.push({ field: 'metric', role: 'row_dimension', label: '\u6307\u6807' });
  }

  for (const metric of metricItems) {
    fieldRoles.push({
      field: metric.code,
      role: needsChart ? 'series' : (isMetricRows ? 'value' : 'series'),
      label: metric.label,
      type: metric.type,
      aliases: [metric.label],
    });
  }

  return {
    schemaVersion: '2.0',
    intent: analysisType,
    scope: {
      departments,
      customers: [],
      scopeType: 'department',
    },
    time: {
      mode: normalizeTimeMode(time.mode || 'unknown'),
      start: normalizedPeriods[0] || null,
      end: normalizedPeriods[normalizedPeriods.length - 1] || null,
      relativeCount: time.relativeMonthCount ?? null,
      relativeUnit: 'month',
      grain: timeGrain.grain || (outputLayout.layout === 'summary_table' ? 'none' : 'month'),
      anchor: time.relativeMonthCount ? 'data_max' : (time.explicit ? 'explicit' : 'current_date'),
      resolvedStart: normalizedPeriods[0] || null,
      resolvedEnd: normalizedPeriods[normalizedPeriods.length - 1] || null,
      periods: normalizedPeriods,
      label: time.label || null,
    },
    dimensions,
    metrics: metricItems,
    comparison: {
      type: comparison.type || 'none',
      axis: comparison.axis || 'none',
      mode: comparison.mode || 'none',
      needDifference: !!comparison.needDifference,
      needGrowthRate: !!comparison.needGrowthRate,
      differenceMode,
      comparePeriodsRequired: !!comparison.comparePeriodsRequired,
    },
    output: {
      tableLayout: outputLayout.layout || 'summary_table',
      chartType: needsChart ? outputLayout.chartType : 'none',
      xField: 'report_month',
      seriesFields: metricItems.map((metric) => metric.code),
      excludedFields: departments.length ? ['department'] : [],
    },
    fieldRoles,
  };
}

export function buildQueryPlan(question, options = {}) {
  const rawQuestion = String(question || '');
  const normalizedQuestion = normalizeText(rawQuestion);
  const vizSpec = options.vizSpec || (() => {
    try { return parseVizIntent(rawQuestion); } catch { return { isVizTweak: false }; }
  })();
  const deterministicIntent = options.deterministicIntent || detectDeterministicIntent(rawQuestion);
  const deptHits = resolveDepartments(rawQuestion);
  const metricHits = resolveMetrics(rawQuestion);
  const metricSpecs = resolveMetricSpecs(rawQuestion);
  const departments = deptHits.map((item) => item.key);
  const metrics = metricSort(metricHits.map((item) => item.key));
  const time = inferTimeMeta(rawQuestion);
  const displayHints = inferDisplayIntent(rawQuestion);
  const aggregationMode = inferAggregationMode(rawQuestion);
  const basePlan = {
    scope: { departments },
    time: { ...time },
    metrics: [...metrics],
  };
  const comparison = inferComparisonMeta(rawQuestion, { departments, metrics, time });
  const timeGrain = resolveTimeGrain({ question: rawQuestion, time, metrics, comparison });
  const analysisType = inferAnalysisType(rawQuestion, deterministicIntent, { departments, metrics, time, comparison, timeGrain });
  const outputLayout = inferOutputLayout(rawQuestion, deterministicIntent, analysisType, { departments, metrics, time, comparison, timeGrain });
  const dimensions = inferDimensions(deterministicIntent, aggregationMode, outputLayout);
  const querySpec = inferQuerySpec({
    departments,
    metricSpecs,
    time,
    comparison,
    outputLayout,
    analysisType,
    displayHints,
    timeGrain,
  });

  const plan = createQueryPlan({
    rawQuestion,
    normalizedQuestion,
    kind: deterministicIntent?.isDeterministic ? deterministicIntent.kind : 'llm-query',
    analysisType,
    confidence: deterministicIntent?.isDeterministic ? 0.92 : 0.45,
    scope: {
      departments,
      sourceHints: deptHits.map((item) => item.source),
      allCustomers: /\u6240\u6709\u5ba2\u6237|\u5168\u90e8\u5ba2\u6237|\u5404\u5ba2\u6237|\u6bcf\u4e2a\u5ba2\u6237|\u5ba2\u6237\u660e\u7ec6/.test(rawQuestion),
    },
    time,
    metrics,
    metricSpecs,
    dimensions,
    comparison,
    display: {
      tableOnly: displayHints.tableOnly || outputLayout.chartType === 'table',
      needChart: querySpec.output.chartType !== 'none',
      chartType: querySpec.output.chartType !== 'none' ? outputLayout.chartType : null,
      layout: outputLayout.layout,
      rowDimension: outputLayout.rowDimension,
      columnDimension: outputLayout.columnDimension,
    },
    execution: {
      preferred: deterministicIntent?.isDeterministic ? 'deterministic' : 'llm',
      deterministic: !!deterministicIntent?.isDeterministic,
      canFallbackToLlm: true,
    },
    querySpec,
    diagnostics: {
      reasons: [
        deterministicIntent?.reason || 'planner-evaluation',
        ...(comparison.reasons || []),
        ...(timeGrain.reasons || []),
      ],
      warnings: [],
      missing: [],
    },
  });

  const invariant = validatePlanInvariants({ basePlan, finalPlan: plan });
  if (!invariant.ok) {
    plan.diagnostics.warnings.push(...invariant.violations.map((item) => `PLAN_INVARIANT_VIOLATION:${item}`));
  }

  if (!departments.length) plan.diagnostics.missing.push('department');
  if (!metrics.length) plan.diagnostics.missing.push('metric');
  if (!time.label && !time.relativeMonthCount) plan.diagnostics.missing.push('time');
  if (time.relativeMonthCount && !time.label) plan.diagnostics.warnings.push('relative month phrase unresolved');
  if (aggregationMode === 'auto' && /1-3月|1月-3月|一季度|Q1/.test(rawQuestion) && !/每个月|逐月|按月/.test(rawQuestion)) {
    plan.diagnostics.warnings.push('range may require explicit total-vs-monthly clarification');
  }
  if (comparison.needDifference && comparison.axis === 'none') {
    plan.diagnostics.warnings.push('difference requested without comparison target');
  }
  if (comparison.ambiguous) {
    plan.diagnostics.warnings.push('comparison target ambiguous');
  }

  const validation = validateQueryPlan(plan);
  if (!validation.ok) plan.diagnostics.warnings.push(...validation.errors);
  plan.diagnostics.warnings.push(...validation.warnings);
  return plan;
}

export function looksLikeExplicitQuery(question) {
  const plan = buildQueryPlan(question);
  return plan.scope.departments.length > 0 || plan.metrics.length > 0 || plan.time.explicit;
}

export function shouldClarifyWithPlan(plan, options = {}) {
  if (!plan) return false;
  if (options.confirmed) return false;
  if (plan.execution?.deterministic && plan.diagnostics?.missing?.length === 0 && !options.preferLlm) return false;
  if (plan.diagnostics?.missing?.includes('department')) return true;
  if (plan.diagnostics?.missing?.includes('metric')) return true;
  if (plan.diagnostics?.warnings?.includes('range may require explicit total-vs-monthly clarification')) return true;
  if (plan.diagnostics?.warnings?.includes('comparison target ambiguous')) return true;
  return false;
}

export function buildClarificationFromPlan(question, plan, options = {}) {
  const clarifications = [];
  const missing = new Set(plan?.diagnostics?.missing || []);
  const warnings = new Set(plan?.diagnostics?.warnings || []);
  const unsupported = Array.isArray(options.unsupported) ? options.unsupported : [];

  if (missing.has('department')) {
    clarifications.push('请确认要分析哪个部门，或者明确说明是否查询全部部门。');
  }
  if (missing.has('time')) {
    clarifications.push('请补充明确的时间范围，例如“2025-01到2026-03”或“以2026-03为止近15个月”。');
  }
  if (missing.has('metric')) {
    clarifications.push('请补充要看的指标，例如销售额、成本、毛利、毛利率、净利润。');
  }
  if (warnings.has('range may require explicit total-vs-monthly clarification')) {
    clarifications.push('请确认你要看区间总额，还是要按每个月分别展开。');
  }
  if (plan?.comparison?.ambiguous) {
    clarifications.push('请确认你要比较的是指标之间、时间之间，还是不同部门/客户之间。');
  }
  if (plan?.comparison?.needDifference && plan?.comparison?.axis !== 'none' && !/差值|增减/.test(clarifications.join(' '))) {
    clarifications.push('我会补差值列，如还需要差异率也可以一起说明。');
  }
  if (unsupported.length) {
    clarifications.push(`当前识别到部分指标暂不稳定支持：${unsupported.join('、')}。可先确认是否保留这些指标继续尝试。`);
  }

  const needClarify = clarifications.length > 0;
  const enrichedParts = [];
  if (plan?.scope?.departments?.length) enrichedParts.push(`部门=${plan.scope.departments.join('、')}`);
  if (plan?.time?.label) enrichedParts.push(`时间=${plan.time.label}`);
  if (plan?.metrics?.length) enrichedParts.push(`指标=${plan.metrics.join('、')}`);
  if (plan?.display?.layout) enrichedParts.push(`布局=${plan.display.layout}`);
  const enrichedQuestion = needClarify
    ? `${question}\n当前系统理解：${enrichedParts.join('；') || '待补充更多信息'}`
    : question;

  return {
    needClarify,
    enrichedQuestion,
    clarifications: clarifications.slice(0, 4),
    detected: {
      departments: plan?.scope?.departments || [],
      metrics: plan?.metrics || [],
      time: plan?.time?.label || null,
      analysisType: plan?.analysisType || null,
      layout: plan?.display?.layout || null,
    },
  };
}

export function isPureTransformRequest(question, previousTable) {
  const q = String(question || '').trim();
  if (!previousTable) return false;
  const historyRef = /上一张|上面|刚才|这个结果|这张表|当前表|刚刚/;
  const transformVerb = /转置|行列调换|换过来|反了|横过来|竖过来|横竖切换|调换一下/;
  if (!historyRef.test(q) || !transformVerb.test(q)) return false;
  return !looksLikeExplicitQuery(q.replace(historyRef, '').replace(transformVerb, ''));
}

export default {
  buildQueryPlan,
  looksLikeExplicitQuery,
  shouldClarifyWithPlan,
  buildClarificationFromPlan,
  isPureTransformRequest,
};
