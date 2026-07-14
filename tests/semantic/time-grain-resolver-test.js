import assert from 'node:assert/strict';
import { resolveTimeGrain } from '../../lib/time-grain-resolver.js';

{
  const result = resolveTimeGrain({
    question: '\u5185\u5bb9\u5e73\u53f0\u4e8b\u4e1a\u90e8\u8fd112\u4e2a\u6708\u6536\u5165\u3001\u6210\u672c\u3001\u51c0\u5229\u6da6',
    time: { relativeMonthCount: 12 },
    metrics: ['\u9500\u552e\u989d', '\u6210\u672c', '\u51c0\u5229\u6da6'],
    comparison: { axis: 'none' },
  });
  assert.equal(result.baseType, 'summary');
  assert.equal(result.grain, 'none');
}

{
  const result = resolveTimeGrain({
    question: '\u5185\u5bb9\u5e73\u53f0\u4e8b\u4e1a\u90e8\u8fd112\u4e2a\u6708\u6bcf\u4e2a\u6708\u7684\u6536\u5165\u3001\u6210\u672c\u3001\u51c0\u5229\u6da6',
    time: { relativeMonthCount: 12 },
    metrics: ['\u9500\u552e\u989d', '\u6210\u672c', '\u51c0\u5229\u6da6'],
    comparison: { axis: 'none' },
  });
  assert.equal(result.baseType, 'trend');
  assert.equal(result.grain, 'month');
}

{
  const result = resolveTimeGrain({
    question: '\u5185\u5bb9\u5e73\u53f0\u4e8b\u4e1a\u90e8\u8fd112\u4e2a\u6708\u6536\u5165\u3001\u6210\u672c\u3001\u51c0\u5229\u6da6\u5bf9\u6bd4',
    time: { relativeMonthCount: 12 },
    metrics: ['\u9500\u552e\u989d', '\u6210\u672c', '\u51c0\u5229\u6da6'],
    comparison: { axis: 'metric' },
  });
  assert.equal(result.baseType, 'trend');
  assert.equal(result.grain, 'month');
}

console.log('time-grain-resolver-test ok');
