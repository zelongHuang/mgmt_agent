function uniq(items = []) {
  return [...new Set(items.filter(Boolean))];
}

function createQuerySpec(partial = {}) {
  return {
    schemaVersion: partial.schemaVersion || '2.0',
    requestId: partial.requestId || null,
    intent: partial.intent || 'summary',
    scope: {
      departments: uniq(partial.scope?.departments || []),
      customers: uniq(partial.scope?.customers || []),
      scopeType: partial.scope?.scopeType || 'department',
    },
    time: {
      mode: partial.time?.mode || 'unknown',
      start: partial.time?.start || null,
      end: partial.time?.end || null,
      relativeCount: partial.time?.relativeCount ?? null,
      relativeUnit: partial.time?.relativeUnit || 'month',
      grain: partial.time?.grain || 'month',
      anchor: partial.time?.anchor || 'explicit',
      resolvedStart: partial.time?.resolvedStart || partial.time?.start || null,
      resolvedEnd: partial.time?.resolvedEnd || partial.time?.end || null,
      periods: Array.isArray(partial.time?.periods) ? partial.time.periods : [],
      label: partial.time?.label || null,
    },
    dimensions: Array.isArray(partial.dimensions) ? partial.dimensions.filter(Boolean) : [],
    metrics: Array.isArray(partial.metrics) ? partial.metrics.filter(Boolean) : [],
    comparison: {
      type: partial.comparison?.type || 'none',
      axis: partial.comparison?.axis || 'none',
      mode: partial.comparison?.mode || 'none',
      needDifference: !!partial.comparison?.needDifference,
      needGrowthRate: !!partial.comparison?.needGrowthRate,
      differenceMode: partial.comparison?.differenceMode || 'amount',
      comparePeriodsRequired: !!partial.comparison?.comparePeriodsRequired,
    },
    output: {
      tableLayout: partial.output?.tableLayout || 'summary_table',
      chartType: partial.output?.chartType || 'none',
      xField: partial.output?.xField || null,
      seriesFields: uniq(partial.output?.seriesFields || []),
      excludedFields: uniq(partial.output?.excludedFields || []),
    },
    fieldRoles: Array.isArray(partial.fieldRoles) ? partial.fieldRoles.filter(Boolean) : [],
  };
}

export function createQueryPlan(partial = {}) {
  return {
    version: 1,
    rawQuestion: partial.rawQuestion || '',
    normalizedQuestion: partial.normalizedQuestion || partial.rawQuestion || '',
    kind: partial.kind || 'unknown',
    analysisType: partial.analysisType || 'unknown',
    confidence: partial.confidence ?? 0,
    scope: {
      departments: uniq(partial.scope?.departments || []),
      sourceHints: uniq(partial.scope?.sourceHints || []),
      allCustomers: !!partial.scope?.allCustomers,
    },
    time: {
      mode: partial.time?.mode || 'unknown',
      label: partial.time?.label || null,
      year: partial.time?.year ?? null,
      months: Array.isArray(partial.time?.months) ? partial.time.months : [],
      periods: Array.isArray(partial.time?.periods) ? partial.time.periods : [],
      relativeMonthCount: partial.time?.relativeMonthCount ?? null,
      explicit: !!partial.time?.explicit,
    },
    metrics: uniq(partial.metrics || []),
    metricSpecs: Array.isArray(partial.metricSpecs) ? partial.metricSpecs.filter(Boolean) : [],
    dimensions: {
      row: partial.dimensions?.row || null,
      column: partial.dimensions?.column || null,
      series: partial.dimensions?.series || null,
      value: partial.dimensions?.value || null,
      comparison: partial.dimensions?.comparison || null,
    },
    comparison: {
      type: partial.comparison?.type || null,
      axis: partial.comparison?.axis || 'none',
      mode: partial.comparison?.mode || 'none',
      needDifference: !!partial.comparison?.needDifference,
      needDifferenceRate: !!partial.comparison?.needDifferenceRate,
      needGrowthRate: !!partial.comparison?.needGrowthRate,
      differenceMode: partial.comparison?.differenceMode || 'none',
      comparePeriodsRequired: !!partial.comparison?.comparePeriodsRequired,
      ambiguous: !!partial.comparison?.ambiguous,
    },
    display: {
      tableOnly: !!partial.display?.tableOnly,
      needChart: !!partial.display?.needChart,
      chartType: partial.display?.chartType || null,
      layout: partial.display?.layout || null,
      rowDimension: partial.display?.rowDimension || null,
      columnDimension: partial.display?.columnDimension || null,
    },
    execution: {
      preferred: partial.execution?.preferred || 'auto',
      deterministic: !!partial.execution?.deterministic,
      canFallbackToLlm: partial.execution?.canFallbackToLlm ?? true,
    },
    querySpec: createQuerySpec(partial.querySpec || {}),
    diagnostics: {
      reasons: uniq(partial.diagnostics?.reasons || []),
      warnings: uniq(partial.diagnostics?.warnings || []),
      missing: uniq(partial.diagnostics?.missing || []),
    },
  };
}

export function validateQueryPlan(plan) {
  const errors = [];
  const warnings = [];

  if (!plan?.rawQuestion) errors.push('missing raw question');
  if (!plan?.scope?.departments?.length) warnings.push('missing department');
  if (!plan?.metrics?.length) warnings.push('missing metric');
  if (!plan?.time?.label) warnings.push('missing time range');
  if (plan?.metricSpecs?.length && plan.metricSpecs.length !== plan.metrics.length) warnings.push('metric specs do not fully cover metrics');

  if (plan?.kind === 'month-metric-table') {
    if (plan.dimensions.row !== '指标') errors.push('month-metric-table row dimension must be 指标');
    if (plan.dimensions.column !== '月份') errors.push('month-metric-table column dimension must be 月份');
  }

  if (plan?.display?.tableOnly && plan?.display?.needChart) {
    errors.push('tableOnly and needChart cannot both be true');
  }

  if (plan?.comparison?.needDifference && !plan?.comparison?.axis && !plan?.comparison?.type) {
    warnings.push('difference requested without explicit comparison type');
  }

  if (!plan?.querySpec?.metrics?.length) {
    warnings.push('querySpec missing metrics');
  }

  if (plan?.display?.needChart) {
    if (!plan?.querySpec?.output?.xField) errors.push('chart querySpec missing xField');
    if (!plan?.querySpec?.output?.seriesFields?.length) errors.push('chart querySpec missing seriesFields');
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings,
  };
}

export function summarizeQueryPlan(plan) {
  return {
    kind: plan.kind,
    analysisType: plan.analysisType,
    departments: plan.scope.departments,
    metrics: plan.metrics,
    metricCodes: plan.metricSpecs.map((metric) => metric.code),
    time: plan.time.label,
    row: plan.dimensions.row,
    column: plan.dimensions.column,
    comparison: plan.comparison,
    layout: plan.display.layout,
    tableOnly: plan.display.tableOnly,
    needChart: plan.display.needChart,
    preferred: plan.execution.preferred,
    querySpec: plan.querySpec,
  };
}

export default {
  createQuerySpec,
  createQueryPlan,
  validateQueryPlan,
  summarizeQueryPlan,
};
