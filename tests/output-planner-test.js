import assert from 'node:assert/strict';
import { inferAnalysisType, inferComparisonMeta, inferOutputLayout } from '../lib/output-planner.js';

{
  const analysisType = inferAnalysisType('查看金融事业部2025年1-3月与2024年1-3月收入成本对比，差值给我一列', { kind: 'period-compare' });
  const comparison = inferComparisonMeta('查看金融事业部2025年1-3月与2024年1-3月收入成本对比，差值给我一列');
  const layout = inferOutputLayout('查看金融事业部2025年1-3月与2024年1-3月收入成本对比，差值给我一列', { kind: 'period-compare' }, analysisType);
  assert.equal(analysisType, 'comparison');
  assert.equal(comparison.needDifference, true);
  assert.equal(layout.layout, 'metric_row_period_column');
}

{
  const analysisType = inferAnalysisType('金融事业部近15个月销售额和成本趋势图', { kind: 'monthly-trend' });
  const layout = inferOutputLayout('金融事业部近15个月销售额和成本趋势图', { kind: 'monthly-trend' }, analysisType);
  assert.equal(analysisType, 'trend');
  assert.equal(layout.layout, 'time_series');
  assert.equal(layout.chartType, 'line');
}

{
  const analysisType = inferAnalysisType('查看法羽收入结构占比', null);
  const layout = inferOutputLayout('查看法羽收入结构占比', null, analysisType);
  assert.equal(analysisType, 'composition');
  assert.equal(layout.layout, 'composition');
}

console.log('output-planner-test ok');
