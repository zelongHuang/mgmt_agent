function toPeriodKey(row = {}) {
  if (row.period) return String(row.period);
  if (row.year && row.month) return `${row.year}-${String(row.month).padStart(2, '0')}`;
  if (row.report_month) return String(row.report_month).slice(0, 7);
  return null;
}

function isRateMetric(metricCode = '', metricType = '') {
  return metricType === 'percentage' || /rate|margin|ratio/i.test(String(metricCode || ''));
}

function formatDifference(value, isRate) {
  if (value == null || Number.isNaN(Number(value))) return null;
  if (isRate) return `${(Number(value) * 100).toFixed(1)}个百分点`;
  return Number(value);
}

export function transformLongMetricRows(rows = [], analysisContext = {}) {
  if (!Array.isArray(rows) || rows.length === 0) return null;
  const sample = rows[0] || {};
  if (!('metric_code' in sample) || !('metric_value' in sample)) return null;

  const metricDefinitions = new Map(
    (analysisContext.metricDefinitions || []).map((item) => [item.metric_code, item])
  );
  const grouped = new Map();
  const periods = [];
  const periodSet = new Set();
  const dataStatus = {
    rowCount: rows.length,
    missingMetrics: [],
    missingPeriods: [],
    warnings: [],
  };

  for (const row of rows) {
    const metricCode = row.metric_code;
    const periodKey = toPeriodKey(row);
    if (!metricCode || !periodKey) continue;
    if (!periodSet.has(periodKey)) {
      periodSet.add(periodKey);
      periods.push(periodKey);
    }
    if (!grouped.has(metricCode)) grouped.set(metricCode, {});
    grouped.get(metricCode)[periodKey] = {
      value: row.metric_value,
      matchedCount: row.matched_count ?? row.metric_matched_count ?? null,
    };
  }

  if (!grouped.size || !periods.length) return null;

  const columns = [
    { key: '指标', label: '指标', role: 'row_dimension', type: 'string' },
    ...periods.map((period) => ({ key: period, label: period, role: 'column_dimension', type: 'date' })),
  ];
  const outputRows = [];

  for (const metricCode of analysisContext.metrics || grouped.keys()) {
    const definition = metricDefinitions.get(metricCode) || null;
    const metricType = definition?.type || null;
    const metricName = definition?.metric_name || metricCode;
    const values = grouped.get(metricCode);

    if (!values) {
      dataStatus.missingMetrics.push(metricCode);
      continue;
    }

    const resultRow = { 指标: metricName };
    for (const period of periods) {
      const cell = values[period];
      if (!cell) {
        resultRow[period] = null;
        continue;
      }
      if (cell.matchedCount === 0) {
        resultRow[period] = null;
        if (!dataStatus.warnings.includes(`${metricCode}:${period}:NO_DATA`)) {
          dataStatus.warnings.push(`${metricCode}:${period}:NO_DATA`);
        }
        continue;
      }
      resultRow[period] = cell.value ?? null;
    }

    if (analysisContext.comparison?.needDifference && periods.length >= 2) {
      const current = values[periods[periods.length - 1]]?.value ?? null;
      const compare = values[periods[periods.length - 2]]?.value ?? null;
      if (current != null && compare != null) {
        const diff = Number(current) - Number(compare);
        resultRow.差值 = diff;
        resultRow.差值显示 = formatDifference(diff, isRateMetric(metricCode, metricType));
      }
    }

    outputRows.push(resultRow);
  }

  if (outputRows.some((row) => Object.prototype.hasOwnProperty.call(row, '差值'))) {
    columns.push({ key: '差值', label: '差值', role: 'series', type: 'number' });
  }

  return {
    columns,
    rows: outputRows,
    dataStatus,
  };
}

export default {
  transformLongMetricRows,
};
