import assert from 'node:assert/strict';

process.env.DB_TYPE = 'mysql';
const { computeDeterministicAnalysis, detectDeterministicIntent, detectMatrixIntent, parsePeriod } = await import('../lib/matrix-engine.js');

let intent = detectDeterministicIntent('对比法羽和炫法每个月销售额，2026年1-3月');
assert.equal(intent.isDeterministic, true, 'monthly department comparison should bypass the LLM');
assert.equal(intent.kind, 'monthly-trend');
assert.deepEqual(intent.matchedDepts.sort(), ['法羽', '炫法'].sort());
assert.deepEqual(intent.matchedMetrics, ['销售额']);

intent = detectDeterministicIntent('查看品维和亿中达的净利润率和占用资金，2026Q1');
assert.equal(intent.isDeterministic, true, 'caibao metric comparison should bypass the LLM');
assert.equal(intent.kind, 'metric-summary');
assert.deepEqual(intent.matchedMetrics.sort(), ['净利润率', '占用资金'].sort());

const matrix = detectMatrixIntent('帮我生成经营分析矩阵，按列排金融事业部、法羽、跃迁，按行排销售额、毛利率，2026年1-3月');
assert.equal(matrix.isMatrix, true, 'explicit matrix wording should use matrix engine');

const totalMatrixIntent = detectDeterministicIntent('帮我生成一张表，不需要图，按列排投资企业（金融事业部、法羽、跃迁），按行排指标（销售额、前五大客户收入占比、毛利率、净利润率、资金周转率、占用资金），这些是2026年1-3月份的总额数');
assert.equal(totalMatrixIntent.isDeterministic, true);
assert.equal(totalMatrixIntent.kind, 'matrix', '1-3月总额 with enterprise columns should aggregate, not expand monthly columns');
assert.deepEqual(totalMatrixIntent.matchedMetrics, ['销售额', '前五大客户收入占比', '毛利率', '净利润率', '资金周转率', '占用资金']);

assert.deepEqual(parsePeriod('2026年1-3月').months, [1, 2, 3]);
assert.deepEqual(parsePeriod('2026Q2').months, [4, 5, 6]);
assert.deepEqual(parsePeriod('2025年全年').months, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
assert.equal(parsePeriod('2025年1月-2026年3月').periods.length, 15);

const mockDb = {
  prepare(sql) {
    return {
      all() {
        if (sql.includes('AS sales')) return [{ sales: 1000, cost: 400, np: 100 }];
        if (sql.includes('AS rec')) return [{ rec: 500, payStaff: 100, pay: 50 }];
        if (sql.includes('GROUP BY customer_name_norm')) return [{ amt: 300 }, { amt: 200 }];
        return [{ v: 1000 }];
      },
    };
  },
};

const trendResult = await computeDeterministicAnalysis('对比法羽和炫法每个月销售额，2026年1-3月', mockDb);
assert.equal(trendResult.success, true);
assert.equal(trendResult.source, 'deterministic-engine');
assert.equal(trendResult.rows.length > 0, true);

const monthTable = await computeDeterministicAnalysis('分析对象是金融事业部，按列排2025年1月-2026年3月的15个月份，按行排收入、成本、毛利、运营成本、管理销售费用以及净利润六个指标的数据值', mockDb);
assert.equal(monthTable.success, true);
assert.equal(monthTable.type, 'month-metric-table');
assert.equal(monthTable.rows.length, 6);
assert.equal(monthTable.columns.length, 16);
assert.deepEqual(monthTable.rows.map((r) => r.指标), ['销售额', '成本', '毛利', '运营成本', '管理销售费用', '净利润']);

const monthRowsIntent = detectDeterministicIntent('帮我生成一张表，是对金融事业部的分析，现在我需要从2025年1月-2026年3月的每个月的收入、成本、毛利润、运营成本、管理销售费用、净利润这些指标的值，行表头是月份，列表头是指标');
assert.equal(monthRowsIntent.isDeterministic, true);
assert.equal(['month-metric-table', 'month-metric-rows'].includes(monthRowsIntent.kind), true);
assert.deepEqual(monthRowsIntent.matchedMetrics, ['销售额', '成本', '毛利', '运营成本', '管理销售费用', '净利润']);

const monthRows = await computeDeterministicAnalysis('帮我生成一张表，是对金融事业部的分析，现在我需要从2025年1月-2026年3月的每个月的收入、成本、毛利润、运营成本、管理销售费用、净利润这些指标的值，行表头是月份，列表头是指标', mockDb);
assert.equal(monthRows.success, true);
assert.equal(['month-metric-table', 'month-metric-rows'].includes(monthRows.type), true);
assert.equal(monthRows.rows.length > 0, true);

console.log('performance-test ok');
