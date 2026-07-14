import assert from 'node:assert/strict';
import { classifyMetricDataState, validateQueryResultAgainstPlan } from '../../lib/query-validator.js';

const zeroState = classifyMetricDataState({
  matchedCount: 3,
  value: 0,
  mappingExists: true,
});
assert.equal(zeroState.code, 'OK');
assert.equal(zeroState.displayValue, 0);

const noDataState = classifyMetricDataState({
  matchedCount: 0,
  value: 0,
  mappingExists: true,
});
assert.equal(noDataState.code, 'NO_DATA');
assert.equal(noDataState.displayValue, null);

const mappingMissState = classifyMetricDataState({
  matchedCount: 0,
  value: null,
  mappingExists: false,
});
assert.equal(mappingMissState.code, 'METRIC_MAPPING_MISS');

const plan = {
  display: { tableOnly: true, layout: 'metric_row_period_column' },
  metrics: ['销售额'],
  kind: 'month-metric-table',
  analysisType: 'matrix',
  comparison: { needDifference: false },
  scope: { departments: ['金融事业部'] },
};

const validation = validateQueryResultAgainstPlan(plan, {
  success: true,
  chart: { type: 'table' },
  display: { tableOnly: true, needChart: false },
  columns: [{ key: '指标', label: '指标' }, { key: '2026-03', label: '2026-03' }],
  rows: [{ 指标: '销售额', '2026-03': null, 部门: '金融事业部' }],
  dataStatus: {
    rowCount: 1,
    missingMetrics: ['律师成本'],
    missingPeriods: [],
    warnings: ['sales_amount:2026-03:NO_DATA'],
  },
});

assert.equal(validation.ok, false);
assert.ok(validation.errors.some((item) => item.includes('missing mapped metrics')));
assert.ok(validation.warnings.includes('sales_amount:2026-03:NO_DATA'));

console.log('no-data-vs-zero-test ok');
