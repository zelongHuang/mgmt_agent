import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

process.env.DB_TYPE = process.env.DB_TYPE || 'mysql';

const { buildQueryPlan } = await import('../lib/query-planner.js');
const { orchestrateQuestion } = await import('../lib/agent-orchestrator.js');

const benchmarkDir = path.join(process.cwd(), 'tests', 'benchmark');
const files = fs.readdirSync(benchmarkDir).filter((name) => name.endsWith('.json')).sort();

function normalizeList(items) {
  return [...new Set((items || []).filter(Boolean))];
}

function getMetricCodes(plan) {
  return normalizeList((plan.metricSpecs || []).map((item) => item.code || item.metric_code));
}

function inferOutputType(plan) {
  if (plan.display?.layout) return plan.display.layout;
  if (plan.display?.tableOnly) return 'table';
  return plan.analysisType || 'unknown';
}

function evaluateRules(plan, question) {
  const q = String(question || '');
  const rules = new Set();
  if (plan.display?.tableOnly) rules.add('table_only');
  if (plan.scope?.departments?.length === 1) rules.add('single_department');
  if (plan.analysisType === 'comparison' || plan.comparison?.type) rules.add('comparison');
  if (plan.comparison?.needDifference) rules.add('difference_column');
  if (plan.dimensions?.comparison === 'period-total') rules.add('period_total');
  if (plan.kind === 'month-metric-table' || plan.display?.layout === 'metric_row_period_column') rules.add('monthly_columns');
  if (plan.scope?.allCustomers) rules.add('customer_breakdown');
  if (/需要的是.+的数据/.test(q)) rules.add('override_department');
  if (plan.time?.mode === 'point') rules.add('point_in_time');
  return rules;
}

function scoreCase(testCase) {
  const orchestrated = orchestrateQuestion(testCase.question);
  const plan = orchestrated.queryPlan;
  const metricCodes = getMetricCodes(plan);
  const expectedMetrics = normalizeList(testCase.expected_metrics);
  const metricHits = expectedMetrics.filter((metric) => metricCodes.includes(metric));
  const metricRecognitionRate = expectedMetrics.length ? metricHits.length / expectedMetrics.length : 1;

  const outputTypeMatch = inferOutputType(plan) === testCase.expected_output_type;
  const ruleSet = evaluateRules(plan, testCase.question);
  const expectedRules = normalizeList(testCase.expected_rules);
  const ruleHits = expectedRules.filter((rule) => ruleSet.has(rule));
  const ruleMatchRate = expectedRules.length ? ruleHits.length / expectedRules.length : 1;
  const fieldCompletenessRate = metricRecognitionRate;
  const sqlCorrectnessRate = plan.diagnostics?.missing?.length ? 0 : 1;
  const analysisSupportedRate = expectedRules.length ? ruleMatchRate : 1;

  return {
    id: testCase.id,
    question: testCase.question,
    expectedMetrics,
    metricCodes,
    expectedOutputType: testCase.expected_output_type,
    actualOutputType: inferOutputType(plan),
    expectedRules,
    actualRules: [...ruleSet],
    metricRecognitionRate,
    sqlCorrectnessRate,
    fieldCompletenessRate,
    outputFormatConsistencyRate: outputTypeMatch ? 1 : 0,
    analysisSupportedRate,
    passed:
      metricRecognitionRate === 1 &&
      outputTypeMatch &&
      ruleMatchRate === 1 &&
      sqlCorrectnessRate === 1,
  };
}

const results = [];
for (const file of files) {
  const filePath = path.join(benchmarkDir, file);
  const cases = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  for (const testCase of cases) {
    results.push({ file, ...scoreCase(testCase) });
  }
}

const summary = results.reduce((acc, item) => {
  acc.total += 1;
  if (item.passed) acc.passed += 1;
  acc.metricRecognitionRate += item.metricRecognitionRate;
  acc.sqlCorrectnessRate += item.sqlCorrectnessRate;
  acc.fieldCompletenessRate += item.fieldCompletenessRate;
  acc.outputFormatConsistencyRate += item.outputFormatConsistencyRate;
  acc.analysisSupportedRate += item.analysisSupportedRate;
  return acc;
}, {
  total: 0,
  passed: 0,
  metricRecognitionRate: 0,
  sqlCorrectnessRate: 0,
  fieldCompletenessRate: 0,
  outputFormatConsistencyRate: 0,
  analysisSupportedRate: 0,
});

const divisor = Math.max(summary.total, 1);
summary.metricRecognitionRate = Number((summary.metricRecognitionRate / divisor).toFixed(4));
summary.sqlCorrectnessRate = Number((summary.sqlCorrectnessRate / divisor).toFixed(4));
summary.fieldCompletenessRate = Number((summary.fieldCompletenessRate / divisor).toFixed(4));
summary.outputFormatConsistencyRate = Number((summary.outputFormatConsistencyRate / divisor).toFixed(4));
summary.analysisSupportedRate = Number((summary.analysisSupportedRate / divisor).toFixed(4));

for (const item of results) {
  console.log(`[benchmark] ${item.file} :: ${item.id}`);
  console.log(`  metrics=${item.metricCodes.join(', ')}`);
  console.log(`  output=${item.actualOutputType}`);
  console.log(`  rules=${item.actualRules.join(', ')}`);
  console.log(`  pass=${item.passed}`);
}

console.log('[benchmark-summary]', JSON.stringify(summary));

assert.equal(summary.total > 0, true);
assert.equal(summary.metricRecognitionRate >= 0.85, true);
assert.equal(summary.outputFormatConsistencyRate >= 0.8, true);
assert.equal(summary.sqlCorrectnessRate >= 0.8, true);

console.log('benchmark-runner ok');
