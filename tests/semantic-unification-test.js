import assert from 'node:assert/strict';

const {
  resolveMetrics,
  resolveMetricSpecs,
  getMetricByCode,
  getMetricByName,
} = await import('../lib/financial-knowledge-base.js');

{
  const hits = resolveMetrics('律师成本');
  assert.equal(hits.length > 0, true);
  assert.equal(hits[0].metric_code, 'lawyer_cost');
  assert.notEqual(hits[0].metric_code, 'cost');
}

{
  const specs = resolveMetricSpecs('律师成本');
  assert.equal(specs.length > 0, true);
  assert.equal(specs[0].code, 'lawyer_cost');
}

{
  const metricByCode = getMetricByCode('lawyer_cost');
  const metricByName = getMetricByName('律师成本');
  assert.equal(metricByCode.metric_name, '律师成本');
  assert.equal(metricByName.metric_code, 'lawyer_cost');
  assert.equal(metricByName.parent_metric, 'cost');
}

console.log('semantic-unification-test ok');
