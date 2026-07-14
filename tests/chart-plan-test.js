import assert from 'node:assert/strict';
import { buildQueryPlan } from '../lib/query-planner.js';
import { buildChartPlan } from '../lib/chart-plan.js';

function monthMetricTableFixture() {
  return {
    type: 'table',
    display: { tableOnly: true, needChart: false },
    columns: [
      { key: '指标', label: '指标' },
      { key: '2025-01', label: '2025-01' },
      { key: '2025-02', label: '2025-02' },
      { key: '总计', label: '总计' },
    ],
    rows: [
      { 指标: '销售额', '2025-01': 100, '2025-02': 200, 总计: 300 },
      { 指标: '成本', '2025-01': 40, '2025-02': 70, 总计: 110 },
    ],
  };
}

function monthlyTrendFixture() {
  return {
    type: 'line',
    columns: [
      { key: '部门', label: '部门' },
      { key: '月份', label: '月份' },
      { key: '销售额', label: '销售额' },
      { key: '成本', label: '成本' },
      { key: '毛利率', label: '毛利率' },
    ],
    rows: [
      { 部门: '金融事业部', 月份: '2026-01', 销售额: 100, 成本: 50, 毛利率: '50.0%' },
      { 部门: '金融事业部', 月份: '2026-02', 销售额: 120, 成本: 60, 毛利率: '50.0%' },
    ],
  };
}

function metricComparisonFixture() {
  return {
    type: 'line',
    display: { tableOnly: false, needChart: true },
    columns: [
      { key: '指标', label: '指标' },
      { key: '2025-04', label: '2025-04' },
      { key: '2025-05', label: '2025-05' },
      { key: '2025-06', label: '2025-06' },
    ],
    rows: [
      { 指标: '销售额', '2025-04': 100, '2025-05': 200, '2025-06': 300 },
      { 指标: '成本', '2025-04': 40, '2025-05': 80, '2025-06': 120 },
      { 指标: '净利润', '2025-04': 20, '2025-05': 60, '2025-06': 90 },
    ],
  };
}

{
  const plan = buildQueryPlan('帮我生成一张表，不需要图，金融事业部2025年1月到2025年2月每个月销售额和成本，列表头是月份，行表头是指标');
  const chartPlan = buildChartPlan(plan, monthMetricTableFixture());
  assert.equal(chartPlan.type, 'table');
  assert.equal(chartPlan.needChart, false);
}

{
  const plan = buildQueryPlan('金融事业部2026年1月到2026年2月每个月销售额、成本和毛利率趋势图');
  const chartPlan = buildChartPlan(plan, monthlyTrendFixture());
  assert.equal(chartPlan.needChart, true);
  assert.equal(chartPlan.type, 'line');
  assert.equal(chartPlan.xField, '月份');
  assert.ok(Array.isArray(chartPlan.series));
  assert.ok(chartPlan.series.some((series) => series.fieldKey === '销售额'));
  assert.ok(chartPlan.series.some((series) => series.fieldKey === '毛利率' && series.valueType === 'percent'));
  assert.equal(chartPlan.series.some((series) => series.fieldKey === '部门'), false);
  assert.equal(chartPlan.series.some((series) => series.fieldKey === '月份'), false);
  assert.equal(chartPlan.excludedFields.includes('department'), true);
}

{
  const plan = buildQueryPlan('内容平台事业部近12个月收入、成本、净利润对比');
  const chartPlan = buildChartPlan(plan, metricComparisonFixture());
  assert.equal(chartPlan.needChart, true);
  assert.equal(chartPlan.type, 'line');
  assert.equal(chartPlan.datasetMode, 'rows-as-series');
  assert.deepEqual(chartPlan.monthColumns, ['2025-04', '2025-05', '2025-06']);
  assert.deepEqual(chartPlan.series.map((series) => series.label), ['销售额', '成本', '净利润']);
}

console.log('chart-plan-test ok');
