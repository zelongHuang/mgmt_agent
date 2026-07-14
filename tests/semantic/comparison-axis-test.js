import assert from 'node:assert/strict';
import { resolveComparisonSemantics } from '../../lib/comparison-resolver.js';

{
  const result = resolveComparisonSemantics({
    question: '\u5185\u5bb9\u5e73\u53f0\u4e8b\u4e1a\u90e8\u8fd112\u4e2a\u6708\u6536\u5165\u3001\u6210\u672c\u3001\u51c0\u5229\u6da6\u5bf9\u6bd4',
    departments: ['\u5185\u5bb9\u5e73\u53f0\u4e8b\u4e1a\u90e8'],
    metrics: ['\u9500\u552e\u989d', '\u6210\u672c', '\u51c0\u5229\u6da6'],
    time: { relativeMonthCount: 12 },
  });
  assert.equal(result.axis, 'metric');
  assert.equal(result.mode, 'trend');
}

{
  const result = resolveComparisonSemantics({
    question: '\u91d1\u878d\u4e8b\u4e1a\u90e82025\u5e741-3\u6708\u4e0e2024\u5e741-3\u6708\u540c\u6bd4',
    departments: ['\u91d1\u878d\u4e8b\u4e1a\u90e8'],
    metrics: ['\u9500\u552e\u989d'],
    time: {},
  });
  assert.equal(result.axis, 'period');
  assert.equal(result.mode, 'year_over_year');
}

{
  const result = resolveComparisonSemantics({
    question: '\u5185\u5bb9\u5e73\u53f0\u4e8b\u4e1a\u90e8\u4e0e\u91d1\u878d\u4e8b\u4e1a\u90e8\u8fd112\u4e2a\u6708\u6536\u5165\u5bf9\u6bd4',
    departments: ['\u5185\u5bb9\u5e73\u53f0\u4e8b\u4e1a\u90e8', '\u91d1\u878d\u4e8b\u4e1a\u90e8'],
    metrics: ['\u9500\u552e\u989d'],
    time: { relativeMonthCount: 12 },
  });
  assert.equal(result.axis, 'entity');
  assert.equal(result.mode, 'side_by_side');
}

console.log('comparison-axis-test ok');
