import assert from 'node:assert/strict';

process.env.DB_TYPE = 'mysql';
const { buildQueryPlan, looksLikeExplicitQuery } = await import('../lib/query-planner.js');
const { validateQueryResultAgainstPlan } = await import('../lib/query-validator.js');

const monthlyPlan = buildQueryPlan('\u5e2e\u6211\u751f\u6210\u4e00\u5f20\u8868\uff0c\u4e0d\u9700\u8981\u56fe\uff0c\u662f\u5bf9\u91d1\u878d\u4e8b\u4e1a\u90e8\u7684\u5206\u6790\uff0c\u73b0\u5728\u6211\u9700\u8981\u4ece2025\u5e741\u6708-2026\u5e743\u6708\u4efd\u6bcf\u4e2a\u6708\u7684\u6536\u5165\u3001\u6210\u672c\u3001\u6bdb\u5229\u6da6\u3001\u8fd0\u8425\u6210\u672c\u3001\u7ba1\u7406\u9500\u552e\u8d39\u7528\u3001\u51c0\u5229\u6da6\u8fd9\u4e9b\u6307\u6807\u7684\u503c\uff0c\u5217\u8868\u5934\u662f\u6708\u4efd\uff0c\u6700\u540e\u4e00\u5217\u52a0\u4e0a\u4e00\u5217\u603b\u8ba1\uff0c\u884c\u8868\u5934\u662f\u6307\u6807');
assert.equal(monthlyPlan.scope.departments[0], '\u91d1\u878d\u4e8b\u4e1a\u90e8');
assert.deepEqual(monthlyPlan.metricSpecs.map((metric) => metric.code), ['sales_amount', 'cost', 'gross_profit', 'operation_cost', 'management_sale_expense', 'net_profit']);
assert.equal(monthlyPlan.analysisType, 'trend');
assert.equal(monthlyPlan.display.layout, 'metric_row_period_column');
assert.equal(monthlyPlan.display.tableOnly, true);
assert.equal(monthlyPlan.display.needChart, false);
assert.equal(monthlyPlan.time.periods.length, 15);

const overridePlan = buildQueryPlan('\u662f\u5bf9\u91d1\u878d\u4e8b\u4e1a\u90e8\u8fd9\u4e2a\u90e8\u95e8\u7684\u5206\u6790\uff08\u9700\u8981\u7684\u662f\u8dc3\u8fc1\u7684\u6570\u636e\uff09\uff0c\u73b0\u5728\u6211\u8981\u770b2025\u5e741\u6708\u52302026\u5e743\u6708\u6536\u5165\u3001\u6210\u672c\u3001\u6bdb\u5229');
assert.deepEqual(overridePlan.scope.departments, ['\u8dc3\u8fc1']);

const totalPlan = buildQueryPlan('\u5e2e\u6211\u770b\u6cd5\u7fbd2026\u5e741-3\u6708\u603b\u7684\u6536\u5165\u6210\u672c\u6bdb\u5229\uff0c\u4e0d\u8981\u62c6\u6210\u6bcf\u4e2a\u6708');
assert.equal(totalPlan.querySpec.time.grain, 'none');

const comparisonPlan = buildQueryPlan('\u67e5\u770b\u91d1\u878d\u4e8b\u4e1a\u90e82025\u5e741-3\u6708\u4efd\u6bcf\u4e2a\u6708\u7684\u542b\u7a0e\u6536\u5165\u3001\u5f8b\u5e08\u6210\u672c\u3001\u6bdb\u5229\u7387\u3001\u8fd0\u8425\u6210\u672c\u3001\u7ba1\u7406\u9500\u552e\u8d39\u7528\u548c\u51c0\u5229\u7387\uff0c\u4e0e\u53bb\u5e742024\u5e741-3\u6708\u4efd\u7684\u5bf9\u6bd4\uff0c\u5dee\u503c\u7ed9\u6211\u4e00\u5217');
assert.equal(comparisonPlan.analysisType, 'comparison');
assert.equal(comparisonPlan.comparison.type, 'period');
assert.equal(comparisonPlan.comparison.axis, 'period');
assert.equal(comparisonPlan.comparison.needDifference, true);
assert.equal(comparisonPlan.display.layout, 'metric_row_period_column');

const metricComparePlan = buildQueryPlan('\u5185\u5bb9\u5e73\u53f0\u4e8b\u4e1a\u90e8\u8fd112\u4e2a\u6708\u6536\u5165\u3001\u6210\u672c\u3001\u51c0\u5229\u6da6\u5bf9\u6bd4');
assert.equal(metricComparePlan.analysisType, 'trend');
assert.equal(metricComparePlan.comparison.axis, 'metric');
assert.equal(metricComparePlan.comparison.mode, 'trend');
assert.equal(metricComparePlan.display.layout, 'metric_row_period_column');
assert.equal(metricComparePlan.display.needChart, true);
assert.equal(metricComparePlan.display.chartType, 'line');

assert.equal(looksLikeExplicitQuery('\u5e2e\u6211\u751f\u6210\u4e00\u5f20\u8868\uff0c\u5217\u8868\u5934\u662f\u6708\u4efd\uff0c\u884c\u8868\u5934\u662f\u6307\u6807\uff0c\u67e5\u8be2\u8dc3\u8fc12025\u5e741\u6708\u52302026\u5e743\u6708\u6536\u5165\u6210\u672c\u6bdb\u5229'), true);

const incompleteValidation = validateQueryResultAgainstPlan(monthlyPlan, {
  success: true,
  chart: { type: 'table' },
  display: { tableOnly: true, needChart: false },
  columns: [{ key: '\u6307\u6807', label: '\u6307\u6807' }, { key: '2025-01', label: '2025-01' }],
  rows: [
    { '\u6307\u6807': '\u9500\u552e\u989d', '2025-01': 1 },
    { '\u6307\u6807': '\u6210\u672c', '2025-01': 1 },
  ],
});
assert.equal(incompleteValidation.ok, false);
assert.ok(incompleteValidation.errors[0].includes('missing metrics'));

const comparisonValidation = validateQueryResultAgainstPlan(comparisonPlan, {
  success: true,
  chart: { type: 'table' },
  display: { tableOnly: true, needChart: false },
  columns: [
    { key: '\u6307\u6807', label: '\u6307\u6807' },
    { key: '2024\u5e741-3\u6708', label: '2024\u5e741-3\u6708' },
    { key: '2025\u5e741-3\u6708', label: '2025\u5e741-3\u6708' },
  ],
  rows: [
    { '\u6307\u6807': '\u9500\u552e\u989d', '2024\u5e741-3\u6708': 100, '2025\u5e741-3\u6708': 120 },
  ],
});
assert.equal(comparisonValidation.ok, false);
assert.ok(comparisonValidation.errors.some((item) => item.includes('difference column')));

console.log('query-plan-test ok');
