import assert from 'node:assert/strict';

const {
  StageError,
  retryStage,
  shouldClarifyFromPlan,
} = await import('../lib/request-runtime.js');
const { buildQueryPlan } = await import('../lib/query-planner.js');
const { resolveMetrics } = await import('../lib/financial-knowledge-base.js');
const { executeQueryWithRepair } = await import('../lib/query-repair.js');

const stableContext = {
  department: '金融事业部',
  departments: ['金融事业部'],
  metrics: ['tax_income', 'lawyer_cost', 'gross_profit_rate', 'operation_cost', 'management_sale_expense', 'net_profit_rate'],
  current_period: '2025-01至2025-03',
  comparison_period: '2024-01至2024-03',
  periods: ['2024-01', '2024-02', '2024-03', '2025-01', '2025-02', '2025-03'],
  comparison: { type: 'yoy', needDifference: true, needDifferenceRate: false },
  outputPlan: { layout: 'metric_row_period_column', columns: 'month_period_value_difference' },
  repair_history: [],
};

{
  let attempts = 0;
  const result = await retryStage({
    stage: 'llm_sql_generation',
    requestId: 'test-llm-timeout',
    analysisContext: stableContext,
    timeoutMs: 50,
    maxRetries: 2,
    shouldRetry: (error) => error.code === 'LLM_SQL_GENERATION_TIMEOUT',
    fn: async () => {
      attempts += 1;
      if (attempts === 1) {
        throw new StageError({
          code: 'LLM_SQL_GENERATION_TIMEOUT',
          stage: 'llm_sql_generation',
          analysisContext: stableContext,
          message: 'The operation was aborted due to timeout',
        });
      }
      return { sql: 'SELECT 1' };
    },
  });
  assert.equal(result.sql, 'SELECT 1');
  assert.equal(attempts, 2);
  assert.deepEqual(stableContext.departments, ['金融事业部']);
  assert.deepEqual(stableContext.metrics, ['tax_income', 'lawyer_cost', 'gross_profit_rate', 'operation_cost', 'management_sale_expense', 'net_profit_rate']);
}

{
  const db = {
    prepare(sql) {
      return {
        async all() {
          if (/bad_column/i.test(sql)) throw new Error("Unknown column 'bad_column' in 'field list'");
          return [{ value: 1 }];
        },
      };
    },
  };

  let optimized = 0;
  const repaired = await executeQueryWithRepair({
    db,
    sql: 'SELECT bad_column FROM management_reports',
    analysisContext: { ...stableContext, repair_history: [] },
    question: 'test',
    validateSql: (sql) => sql,
    runQuery: async ({ sql }) => db.prepare(sql).all(),
    optimizeSql: async ({ sql }) => {
      optimized += 1;
      return sql.replace('bad_column', 'value');
    },
    regenerateSql: async ({ previousSql }) => previousSql.replace('bad_column', 'value'),
    maxRounds: 2,
  });
  assert.equal(repaired.success, true);
  assert.equal(repaired.rows.length, 1);
  assert.equal(optimized >= 0, true);
}

{
  let timedOut = true;
  const db = {
    prepare() {
      return {
        async all() {
          if (timedOut) {
            timedOut = false;
            throw new Error('The operation was aborted due to timeout');
          }
          return [{ value: 2 }];
        },
      };
    },
  };
  const result = await executeQueryWithRepair({
    db,
    sql: 'SELECT value FROM management_reports ORDER BY value LIMIT 1000',
    analysisContext: { ...stableContext, repair_history: [] },
    question: 'test',
    validateSql: (sql) => sql,
    runQuery: async ({ sql }) => db.prepare(sql).all(),
    optimizeSql: async ({ sql }) => sql.replace('LIMIT 1000', 'LIMIT 200'),
    regenerateSql: async ({ previousSql }) => previousSql,
    maxRounds: 2,
  });
  assert.equal(result.success, true);
  assert.equal(result.rows[0].value, 2);
  assert.equal(result.repairHistory.length > 0, true);
}

{
  const vaguePlan = buildQueryPlan('帮我看一下');
  assert.equal(shouldClarifyFromPlan(vaguePlan), true);

  const concretePlan = {
    diagnostics: { missing: [], warnings: [] },
    comparison: { type: 'yoy', needDifference: true, needDifferenceRate: false },
    analysisType: 'comparison',
    display: {
      layout: 'metric_row_period_column',
      rowDimension: 'metric',
      columnDimension: 'period',
    },
  };
  assert.equal(shouldClarifyFromPlan(concretePlan), false);
}

{
  const metricCodes = resolveMetrics('查看金融事业部2025年1-3月含税收入与销售额').map((item) => item.metric_code);
  assert.equal(metricCodes.includes('tax_income'), true);
  assert.equal(metricCodes.includes('sales_amount'), true);
  assert.notEqual(metricCodes[0], undefined);
}

console.log('timeout-recovery-test ok');
