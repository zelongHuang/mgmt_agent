import assert from 'node:assert/strict';
import { getMetricPhysicalDefinition } from '../../lib/financial-knowledge-base.js';
import { validateMetricPhysicalDefinition } from '../../lib/schema-registry.js';

const taxIncome = getMetricPhysicalDefinition('tax_income');
assert.equal(taxIncome.metricCode, 'tax_income');
assert.equal(taxIncome.sourceTable, 'mgmt_dwd_management_report_monthly');
assert.equal(taxIncome.valueColumn, 'amount');
assert.equal(taxIncome.subjectColumn, 'level1_subject');
assert.deepEqual(taxIncome.subjectValues, ['含税收入']);

const taxIncomeValidation = validateMetricPhysicalDefinition(taxIncome);
assert.equal(taxIncomeValidation.ok, true);

const lawyerCost = getMetricPhysicalDefinition('lawyer_cost');
assert.equal(lawyerCost.metricCode, 'lawyer_cost');
assert.equal(lawyerCost.sourceTable, 'management_reports');
assert.equal(lawyerCost.valueColumn, 'value');
assert.equal(lawyerCost.subjectColumn, 'category');
assert.ok(lawyerCost.subjectValues.includes('律师成本'));

const lawyerCostValidation = validateMetricPhysicalDefinition(lawyerCost);
assert.equal(lawyerCostValidation.ok, true);

const salesAmount = getMetricPhysicalDefinition('sales_amount');
assert.equal(salesAmount.metricCode, 'sales_amount');
assert.notDeepEqual(salesAmount.subjectValues, taxIncome.subjectValues);

console.log('metric-physical-mapping-test ok');
