function getColumns(tableData) {
  if (Array.isArray(tableData?.columns)) return tableData.columns;
  if (Array.isArray(tableData?.cols)) {
    return tableData.cols.map((col) => ({
      key: col.k,
      label: col.l,
      type: col.t,
    }));
  }
  return [];
}

function getRows(tableData) {
  return Array.isArray(tableData?.rows) ? tableData.rows : [];
}

function getFieldCandidates(field, label, aliases = []) {
  return [field, label, ...(aliases || [])].filter(Boolean).map((item) => String(item));
}

function findColumn(columns, candidates = []) {
  const normalized = candidates.map((item) => String(item).toLowerCase());
  return columns.find((col) => {
    const key = String(col.key || '').toLowerCase();
    const label = String(col.label || '').toLowerCase();
    return normalized.includes(key) || normalized.includes(label);
  }) || null;
}

function resolveXField(querySpec, columns) {
  const explicit = querySpec?.output?.xField;
  const monthRole = (querySpec?.fieldRoles || []).find((role) => role.role === 'x_axis');
  const candidates = [
    explicit,
    monthRole?.field,
    monthRole?.label,
    'report_month',
    'period',
    '月份',
    'month',
  ].filter(Boolean);
  const matched = findColumn(columns, candidates);
  return matched ? matched.key : null;
}

function resolveSeries(querySpec, columns) {
  const metricDefs = querySpec?.metrics || [];
  const roles = querySpec?.fieldRoles || [];
  const series = [];

  for (const metric of metricDefs) {
    const role = roles.find((item) => item.field === metric.code && item.role === 'series');
    const column = findColumn(columns, getFieldCandidates(metric.code, metric.label, role?.aliases || []));
    if (!column) continue;
    series.push({
      fieldKey: column.key,
      label: metric.label || column.label || column.key,
      valueType: metric.type === 'percentage' ? 'percent' : 'amount',
      axis: metric.type === 'percentage' ? 'right' : 'left',
      metricCode: metric.code,
    });
  }

  return series;
}

export function buildChartPlan(queryPlan, tableData) {
  const columns = getColumns(tableData);
  const rows = getRows(tableData);
  const querySpec = queryPlan?.querySpec || null;
  const layout = queryPlan?.display?.layout || querySpec?.output?.tableLayout || null;
  const chartType = querySpec?.output?.chartType || queryPlan?.display?.chartType || tableData?.type || 'line';

  if (!columns.length) {
    return {
      type: 'table',
      needChart: false,
      axes: { x: null, y: null, yRight: null },
      series: [],
      excludedFields: [],
      reason: 'no-columns',
    };
  }

  const metricRowChartEligible =
    layout === 'metric_row_period_column'
    && chartType
    && chartType !== 'table'
    && queryPlan?.display?.needChart !== false
    && tableData?.display?.needChart !== false
    && querySpec?.output?.chartType !== 'none';

  if (metricRowChartEligible) {
    const labelColumn = columns[0] || null;
    const monthColumns = columns.slice(1).filter((col) => /^\d{4}-\d{2}$/.test(String(col.label || col.key || '')));
    const series = [];
    const metrics = querySpec?.metrics || [];

    for (const metric of metrics) {
      const row = rows.find((item) => String(item?.[labelColumn?.key] ?? '') === String(metric.label || metric.code));
      if (!row) continue;
      series.push({
        fieldKey: metric.code,
        label: metric.label || metric.code,
        valueType: metric.type === 'percentage' ? 'percent' : 'amount',
        axis: metric.type === 'percentage' ? 'right' : 'left',
        metricCode: metric.code,
      });
    }

    if (labelColumn && monthColumns.length >= 2 && series.length) {
      const percentSeries = series.filter((item) => item.valueType === 'percent');
      const amountSeries = series.filter((item) => item.valueType !== 'percent');
      return {
        type: chartType,
        needChart: true,
        datasetMode: 'rows-as-series',
        axes: {
          x: 'period_columns',
          y: amountSeries.length ? '金额' : null,
          yRight: percentSeries.length ? '百分比' : null,
        },
        labelField: labelColumn.key,
        monthColumns: monthColumns.map((col) => col.key),
        series,
        excludedFields: querySpec?.output?.excludedFields || [],
        titleMetrics: metrics.map((metric) => metric.label),
        reason: 'metric-row-period-chart',
      };
    }
  }

  if (
    queryPlan?.display?.tableOnly
    || tableData?.display?.needChart === false
    || tableData?.chart?.type === 'table'
    || tableData?.type === 'table'
    || querySpec?.output?.chartType === 'none'
  ) {
    return {
      type: 'table',
      needChart: false,
      axes: { x: null, y: null, yRight: null },
      series: [],
      excludedFields: querySpec?.output?.excludedFields || [],
      reason: 'table-only',
    };
  }

  const xField = resolveXField(querySpec, columns);
  const series = resolveSeries(querySpec, columns).filter((item) => item.fieldKey !== xField);
  const percentSeries = series.filter((item) => item.valueType === 'percent');
  const amountSeries = series.filter((item) => item.valueType !== 'percent');

  if (!xField || !series.length) {
    return {
      type: 'table',
      needChart: false,
      axes: { x: null, y: null, yRight: null },
      series: [],
      excludedFields: querySpec?.output?.excludedFields || [],
      reason: !xField ? 'missing-x-field' : 'missing-series',
    };
  }

  return {
    type: chartType,
    needChart: true,
    datasetMode: 'columns-as-series',
    axes: {
      x: xField,
      y: amountSeries.length ? '金额' : null,
      yRight: percentSeries.length ? '百分比' : null,
    },
    xField,
    series,
    excludedFields: querySpec?.output?.excludedFields || [],
    titleMetrics: (querySpec?.metrics || []).map((metric) => metric.label),
    reason: 'query-spec',
  };
}

export default {
  buildChartPlan,
};
