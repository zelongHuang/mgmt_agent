import assert from 'node:assert/strict';
import { classifyTechnicalError, snapshotAnalysisContext } from '../../lib/request-runtime.js';

const context = {
  department: '金融事业部',
  departments: ['金融事业部'],
  metrics: ['tax_income', 'lawyer_cost'],
  periods: ['2025-01', '2025-02', '2025-03'],
  querySpec: {
    schemaVersion: 1,
    intent: 'comparison',
    output: {
      xField: 'report_month',
      seriesFields: ['tax_income', 'lawyer_cost'],
    },
  },
};

const timeoutError = classifyTechnicalError(new Error('The operation was aborted due to timeout'), 'database_query');
assert.equal(timeoutError.code, 'DATABASE_QUERY_TIMEOUT');

const sqlError = classifyTechnicalError(new Error("Unknown column 'x' in 'field list'"), 'database_query');
assert.equal(sqlError.code, 'DATABASE_QUERY_SQL_ERROR');

const networkError = classifyTechnicalError(new Error('fetch failed'), 'llm_sql_generation');
assert.equal(networkError.code, 'LLM_SQL_GENERATION_NETWORK_ERROR');

const snapshot = snapshotAnalysisContext(context);
assert.deepEqual(snapshot.querySpec.output.seriesFields, ['tax_income', 'lawyer_cost']);
assert.equal(snapshot.querySpec.output.xField, 'report_month');

console.log('error-classification-test ok');
