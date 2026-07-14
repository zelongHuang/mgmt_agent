import assert from 'node:assert/strict';

process.env.DB_TYPE = 'mysql';

const { buildQueryPlan } = await import('../../lib/query-planner.js');

const plan = buildQueryPlan('\u5185\u5bb9\u5e73\u53f0\u4e8b\u4e1a\u90e8\u8fd112\u4e2a\u6708\u6536\u5165\u3001\u6210\u672c\u3001\u51c0\u5229\u6da6\u5bf9\u6bd4');

assert.deepEqual(plan.scope.departments, ['\u5185\u5bb9\u5e73\u53f0\u4e8b\u4e1a\u90e8']);
assert.deepEqual(plan.metrics, ['\u9500\u552e\u989d', '\u6210\u672c', '\u51c0\u5229\u6da6']);
assert.equal(plan.analysisType, 'trend');
assert.equal(plan.comparison.axis, 'metric');
assert.equal(plan.comparison.mode, 'trend');
assert.equal(plan.comparison.needDifference, false);
assert.equal(plan.display.layout, 'metric_row_period_column');

console.log('compositional-semantics-test ok');
