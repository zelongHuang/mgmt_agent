import assert from 'node:assert/strict';
import { buildMysqlSystemPrompt, desensitizeRows, restoreAnalysisTokens, selectRelevantTables, SEMANTIC } from '../lib/semantic-layer.js';

const prompt = buildMysqlSystemPrompt('法羽 2026年1-3月销售额');

assert.ok(!prompt.includes('mgmt_dwd_management_report_monthly'), 'LLM prompt must not expose real management-report table names');
assert.ok(!prompt.includes('mgmt_dwd_financial_statement'), 'LLM prompt must not expose real financial-statement table names');
assert.equal(Object.keys(SEMANTIC.unsupported).length, 0, 'implemented deterministic metrics must not be listed as unsupported');

const cols = [
  { key: '客户名称', label: '客户名称' },
  { key: '部门', label: '部门' },
  { key: '金额', label: '金额' },
];
const rows = [{ 客户名称: '真实客户A', 部门: '法羽', 金额: 12345 }];
const { desensitizedRows, tokenMap } = desensitizeRows(rows, cols);

assert.notEqual(desensitizedRows[0].客户名称, '真实客户A', 'customer names must be tokenized before LLM analysis');
assert.notEqual(desensitizedRows[0].部门, '法羽', 'department names must be tokenized before LLM analysis');
assert.ok(Object.keys(tokenMap).length >= 2, 'token map should contain sensitive values');

const restored = restoreAnalysisTokens({ summary: `${desensitizedRows[0].客户名称} 属于 ${desensitizedRows[0].部门}` }, tokenMap);
assert.equal(restored.summary, '真实客户A 属于 法羽', 'analysis text should be restored for frontend display');

const tables = selectRelevantTables('法羽和品维销售额对比');
assert.ok(tables.some(t => t.code === 't_fact'), 'management-report source should be selected for guanbao departments');
assert.ok(tables.some(t => t.code === 't_fs'), 'financial-statement source should be selected for caibao companies');
assert.ok(tables.every(t => Number(t.rows) > 0 || ['t_fact', 't_fs'].includes(t.code)), 'empty legacy tables should not be selected');

console.log('security-test ok');
