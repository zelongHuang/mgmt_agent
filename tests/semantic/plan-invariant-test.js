import assert from 'node:assert/strict';
import { validatePlanInvariants } from '../../lib/plan-invariant-validator.js';

const basePlan = {
  scope: { departments: ['\u5185\u5bb9\u5e73\u53f0\u4e8b\u4e1a\u90e8'] },
  time: { relativeMonthCount: 12, periods: [] },
  metrics: ['\u9500\u552e\u989d', '\u6210\u672c', '\u51c0\u5229\u6da6'],
};

{
  const result = validatePlanInvariants({
    basePlan,
    finalPlan: {
      scope: { departments: ['\u5185\u5bb9\u5e73\u53f0\u4e8b\u4e1a\u90e8'] },
      time: { relativeMonthCount: 12, periods: [] },
      metrics: ['\u9500\u552e\u989d', '\u6210\u672c', '\u51c0\u5229\u6da6'],
      comparison: { axis: 'metric', comparePeriodsRequired: false },
    },
  });
  assert.equal(result.ok, true);
}

{
  const result = validatePlanInvariants({
    basePlan,
    finalPlan: {
      scope: { departments: ['\u91d1\u878d\u4e8b\u4e1a\u90e8'] },
      time: { relativeMonthCount: 12, periods: [] },
      metrics: ['\u9500\u552e\u989d', '\u6210\u672c', '\u51c0\u5229\u6da6'],
      comparison: { axis: 'metric', comparePeriodsRequired: false },
    },
  });
  assert.equal(result.ok, false);
  assert.ok(result.violations.includes('department-changed-after-operator'));
}

console.log('plan-invariant-test ok');
