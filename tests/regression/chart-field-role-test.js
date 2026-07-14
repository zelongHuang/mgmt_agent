import assert from 'node:assert/strict';
import { buildQueryPlan } from '../../lib/query-planner.js';
import { buildChartPlan } from '../../lib/chart-plan.js';

const plan = buildQueryPlan('金融事业部从2025年1月到2026年3月近15个月的成本与销售额变化趋势图');
const querySpec = plan.querySpec;

assert.equal(querySpec.output.xField, 'report_month');
assert.deepEqual(querySpec.output.seriesFields, ['cost', 'sales_amount']);
assert.equal(querySpec.output.excludedFields.includes('department'), true);

const monthRole = querySpec.fieldRoles.find((item) => item.field === 'report_month');
assert.equal(monthRole?.role, 'x_axis');

const departmentRole = querySpec.fieldRoles.find((item) => item.field === 'department');
assert.equal(departmentRole?.role, 'filter_dimension');

const fixture = {
  type: 'line',
  columns: [
    { key: '部门', label: '部门' },
    { key: '月份', label: '月份' },
    { key: '成本', label: '成本' },
    { key: '销售额', label: '销售额' },
  ],
  rows: [
    { 部门: '金融事业部', 月份: '2025-01', 成本: 10, 销售额: 20 },
    { 部门: '金融事业部', 月份: '2025-02', 成本: 12, 销售额: 22 },
  ],
};

const chartPlan = buildChartPlan(plan, fixture);
assert.equal(chartPlan.xField, '月份');
assert.deepEqual(chartPlan.series.map((item) => item.fieldKey), ['成本', '销售额']);
assert.equal(chartPlan.series.some((item) => item.fieldKey === '部门'), false);
assert.equal(chartPlan.series.some((item) => item.fieldKey === '月份'), false);

console.log('chart-field-role-test ok');
