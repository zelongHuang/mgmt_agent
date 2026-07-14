export function createAnalysisContext({
  userQuestion = '',
  resolvedQuestion = '',
  queryPlan = null,
  knowledge = null,
  sql = '',
  result = null,
  chartType = null,
  ruleFindings = [],
  repairHistory = [],
  outputPlan = null,
} = {}) {
  const comparisonAxis = queryPlan?.comparison?.axis || 'none';
  return {
    userQuestion,
    resolvedQuestion: resolvedQuestion || userQuestion,
    schemaVersion: queryPlan?.querySpec?.schemaVersion || '2.0',
    department: queryPlan?.scope?.departments?.[0] || null,
    departments: queryPlan?.scope?.departments || [],
    metrics: queryPlan?.metrics || [],
    metricDefinitions: knowledge?.metrics || [],
    querySpec: queryPlan?.querySpec || null,
    period: queryPlan?.time?.label || null,
    periods: queryPlan?.time?.periods || [],
    current_period: queryPlan?.time?.label || null,
    comparison_period: comparisonAxis === 'period' ? (queryPlan?.comparison?.label || queryPlan?.time?.label || null) : null,
    comparison: queryPlan?.comparison || {
      type: null,
      axis: 'none',
      mode: 'none',
      needDifference: false,
      needDifferenceRate: false,
    },
    rules: ruleFindings,
    sql,
    result,
    chartType: chartType || queryPlan?.display?.chartType || null,
    outputFormat: queryPlan?.display?.layout || null,
    layout: queryPlan?.display?.rowDimension === 'metric' ? 'metric_as_rows' : queryPlan?.display?.layout || null,
    outputPlan: outputPlan || {
      layout: queryPlan?.display?.layout || null,
      rowDimension: queryPlan?.display?.rowDimension || null,
      columnDimension: queryPlan?.display?.columnDimension || null,
      columns: queryPlan?.comparison?.needDifference && comparisonAxis === 'period' ? 'month_period_value_difference' : null,
      xField: queryPlan?.querySpec?.output?.xField || null,
      seriesFields: queryPlan?.querySpec?.output?.seriesFields || [],
      excludedFields: queryPlan?.querySpec?.output?.excludedFields || [],
    },
    tableOnly: !!queryPlan?.display?.tableOnly,
    needChart: !!queryPlan?.display?.needChart,
    execution: queryPlan?.execution || null,
    repair_history: Array.isArray(repairHistory) ? repairHistory : [],
  };
}

export function validateAnalysisContext(context) {
  const errors = [];
  const warnings = [];

  if (!context.userQuestion) errors.push('missing userQuestion');
  if (!context.metrics?.length) warnings.push('missing metrics');
  if (!context.period && !context.querySpec?.time?.relativeCount) warnings.push('missing period');
  if (!context.departments?.length) warnings.push('missing departments');

  return {
    ok: errors.length === 0,
    errors,
    warnings,
  };
}

export default {
  createAnalysisContext,
  validateAnalysisContext,
};
