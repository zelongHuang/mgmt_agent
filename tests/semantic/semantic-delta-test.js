import assert from 'node:assert/strict';

process.env.DB_TYPE = 'mysql';
const { buildQueryPlan } = await import('../../lib/query-planner.js');

const base = buildQueryPlan('\u5185\u5bb9\u5e73\u53f0\u4e8b\u4e1a\u90e8\u8fd112\u4e2a\u6708\u6536\u5165\u3001\u6210\u672c\u3001\u51c0\u5229\u6da6');
const variant = buildQueryPlan('\u5185\u5bb9\u5e73\u53f0\u4e8b\u4e1a\u90e8\u8fd112\u4e2a\u6708\u6536\u5165\u3001\u6210\u672c\u3001\u51c0\u5229\u6da6\u5bf9\u6bd4');

assert.deepEqual(base.scope.departments, variant.scope.departments);
assert.deepEqual(base.metrics, variant.metrics);
assert.equal(base.time.relativeMonthCount, variant.time.relativeMonthCount);
assert.notEqual(base.analysisType, variant.analysisType);
assert.equal(variant.comparison.axis, 'metric');
assert.equal(variant.comparison.mode, 'trend');

console.log('semantic-delta-test ok');
