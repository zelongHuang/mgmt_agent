import { desensitizeRows, restoreAnalysisTokens } from '../lib/semantic-layer.js';

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

const cols = [
  { key: 'department', label: '部门' },
  { key: 'customer_name', label: '客户名称' },
  { key: 'subject_name', label: '科目名称' },
  { key: 'amount', label: '金额' },
];

const rows = [
  { department: '金融事业部', customer_name: '阿里巴巴', subject_name: '含税收入', amount: 123456 },
  { department: '法羽', customer_name: '阿里巴巴', subject_name: '律师成本', amount: 654321 },
];

const { desensitizedRows, tokenMap } = desensitizeRows(rows, cols);

assert(desensitizedRows[0].department !== '金融事业部', 'department should be tokenized');
assert(desensitizedRows[0].customer_name !== '阿里巴巴', 'customer should be tokenized');
assert(desensitizedRows[0].subject_name !== '含税收入', 'subject should be tokenized');
assert(desensitizedRows[0].amount === 123456, 'numeric amount should stay unchanged');
assert(Object.keys(tokenMap).length >= 4, 'token map should include sensitive replacements');

const analysis = {
  summary: `本次重点客户是 ${desensitizedRows[0].customer_name}，所属部门 ${desensitizedRows[0].department}`,
  trends: [`${desensitizedRows[1].subject_name} 有波动`],
  anomalies: [],
  suggestions: [`继续关注 ${desensitizedRows[1].department}`],
  followUps: [`核查 ${desensitizedRows[0].customer_name} 的明细`],
};

restoreAnalysisTokens(analysis, tokenMap);

assert(analysis.summary.includes('阿里巴巴'), 'customer token should restore in summary');
assert(analysis.summary.includes('金融事业部'), 'department token should restore in summary');
assert(analysis.trends[0].includes('律师成本'), 'subject token should restore in trends');
assert(analysis.suggestions[0].includes('法羽'), 'department token should restore in suggestions');

console.log(JSON.stringify({
  ok: true,
  tokenCount: Object.keys(tokenMap).length,
  tokenPreview: tokenMap,
  restored: analysis,
}, null, 2));
