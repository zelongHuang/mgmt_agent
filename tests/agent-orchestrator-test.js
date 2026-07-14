import assert from 'node:assert/strict';

const {
  orchestrateQuestion,
  runFinancialAnalysisAgent,
} = await import('../lib/agent-orchestrator.js');

{
  const orchestrated = orchestrateQuestion('帮我看金融事业部2025年1月到2026年3月每个月的收入、成本、毛利、运营成本、管理销售费用和净利润，不要图，列表头是月份，行表头是指标');
  assert.equal(orchestrated.queryPlan.scope.departments[0], '金融事业部');
  assert.equal(orchestrated.analysisContext.department, '金融事业部');
  assert.equal(orchestrated.analysisContext.outputFormat, 'metric_row_period_column');
  assert.equal(orchestrated.knowledge.metrics.length >= 6, true);
}

{
  const orchestrated = orchestrateQuestion('查看知识产权事业部2026年1-3月与2025年1-3月的销售额、成本、毛利率、运营成本、管理销售费用和净利润率对比，差值也给我');
  assert.equal(orchestrated.queryPlan.analysisType, 'comparison');
  assert.equal(orchestrated.queryPlan.comparison.needDifference, true);

  const analysis = runFinancialAnalysisAgent(orchestrated.analysisContext, {
    columns: [
      { key: '指标', label: '指标' },
      { key: '2026年1-3月', label: '2026年1-3月' },
      { key: '2025年1-3月', label: '2025年1-3月' },
      { key: '差值', label: '差值' },
    ],
    rows: [
      { 指标: '销售额', '2026年1-3月': 1200, '2025年1-3月': 1000, 差值: 200 },
      { 指标: '成本', '2026年1-3月': 900, '2025年1-3月': 700, 差值: 200 },
      { 指标: '毛利率', '2026年1-3月': 0.25, '2025年1-3月': 0.3, 差值: -0.05 },
      { 指标: '管理销售费用', '2026年1-3月': 180, '2025年1-3月': 120, 差值: 60 },
      { 指标: '净利润率', '2026年1-3月': 0.05, '2025年1-3月': 0.12, 差值: -0.07 },
    ],
  });

  assert.equal(analysis.findings.length > 0, true);
  assert.equal(analysis.ruleHits.includes('cost-growth-faster-than-revenue'), true);
}

{
  const orchestrated = orchestrateQuestion('show me data');
  assert.equal(orchestrated.clarification.needClarify, true);
  assert.equal(orchestrated.clarification.clarifications.length > 0, true);
}

console.log('agent-orchestrator-test ok');
