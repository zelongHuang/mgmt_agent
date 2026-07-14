function indicatorRows(result) {
  return Array.isArray(result?.rows)
    ? result.rows.map((row) => row['\u6307\u6807'] || row['\u9879\u76ee'] || row.Metric || row.metric).filter(Boolean)
    : [];
}

function columnLabels(result) {
  return Array.isArray(result?.columns) ? result.columns.map((col) => col.label || col.key) : [];
}

function rowDepartments(result) {
  return Array.isArray(result?.rows)
    ? result.rows.map((row) => row['\u90e8\u95e8']).filter(Boolean)
    : [];
}

export function classifyMetricDataState({ matchedCount, value, mappingExists = true } = {}) {
  if (!mappingExists) {
    return {
      code: 'METRIC_MAPPING_MISS',
      ok: false,
      displayValue: null,
    };
  }

  if (Number(matchedCount || 0) === 0) {
    return {
      code: 'NO_DATA',
      ok: false,
      displayValue: null,
    };
  }

  return {
    code: 'OK',
    ok: true,
    displayValue: value ?? 0,
  };
}

export function validateQueryResultAgainstPlan(plan, result) {
  const errors = [];
  const warnings = [];

  if (!plan || !result?.success) {
    return { ok: false, errors: ['missing successful result'], warnings };
  }

  const labels = indicatorRows(result);
  const cols = columnLabels(result);
  const departments = rowDepartments(result);
  const dataStatus = result?.dataStatus || null;
  const comparisonAxis = plan.comparison?.axis || (plan.analysisType === 'comparison' ? 'period' : 'none');

  if (plan.display?.tableOnly && result?.display?.needChart !== false && result?.chart?.type && result.chart.type !== 'table') {
    errors.push('query plan requested table-only output');
  }

  if (plan.metrics?.length && labels.length) {
    const missingMetrics = plan.metrics.filter((metric) => !labels.includes(metric));
    if (missingMetrics.length && (
      plan.display?.layout === 'metric_row_period_column'
      || plan.kind === 'month-metric-table'
      || plan.kind === 'period-compare'
      || plan.kind === 'period-compare-monthly'
    )) {
      errors.push(`missing metrics: ${missingMetrics.join(', ')}`);
    }
  }

  if (plan.kind === 'month-metric-table') {
    if (!cols.includes('\u6307\u6807')) warnings.push('result missing 指标 column');
    if (!cols.some((label) => /^20\d{2}-\d{2}$/.test(String(label)))) warnings.push('result missing monthly columns');
  }

  if (comparisonAxis === 'period') {
    const periodCols = cols.filter((label) => /20\d{2}|Q[1-4]|\u5b63\u5ea6|\u540c\u671f/.test(String(label)));
    if (periodCols.length < 2) errors.push('comparison result missing both comparison periods');
    if (plan.comparison?.needDifference && !cols.some((label) => /\u5dee\u503c|\u589e\u51cf/.test(String(label)))) {
      errors.push('comparison result missing difference column');
    }
  }

  if (comparisonAxis === 'metric' && plan.display?.layout === 'metric_row_period_column') {
    if (!cols.includes('\u6307\u6807')) errors.push('metric comparison result missing 指标 column');
    if (!cols.some((label) => /^20\d{2}-\d{2}$/.test(String(label)))) {
      errors.push('metric comparison result missing monthly columns');
    }
  }

  if (plan.analysisType === 'trend' && plan.display?.layout === 'time_series') {
    if (!cols.some((label) => /\u6708\u4efd|\u6708|20\d{2}-\d{2}/.test(String(label)))) {
      errors.push('trend result missing time column');
    }
    if (plan.metrics?.length && !plan.metrics.some((metric) => cols.includes(metric) || labels.includes(metric))) {
      errors.push('trend result missing planned metric columns');
    }
  }

  if (plan.scope?.departments?.length === 1 && departments.some((dept) => dept !== plan.scope.departments[0])) {
    errors.push('result includes departments outside the query plan');
  }

  if (dataStatus?.missingMetrics?.length) {
    errors.push(`result missing mapped metrics: ${dataStatus.missingMetrics.join(', ')}`);
  }

  if (dataStatus?.missingPeriods?.length) {
    errors.push(`result missing periods: ${dataStatus.missingPeriods.join(', ')}`);
  }

  if (Array.isArray(dataStatus?.warnings)) {
    warnings.push(...dataStatus.warnings);
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings,
  };
}

export default {
  classifyMetricDataState,
  validateQueryResultAgainstPlan,
};
