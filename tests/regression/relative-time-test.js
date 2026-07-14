import assert from 'node:assert/strict';
import { buildQueryPlan } from '../../lib/query-planner.js';
import { resolveQuerySpecTime } from '../../lib/time-resolver.js';

const plan = buildQueryPlan('帮我看金融事业部近15个月的成本与销售额变化趋势');

assert.equal(plan.querySpec.time.mode, 'relative');
assert.equal(plan.querySpec.time.relativeCount, 15);
assert.equal(plan.querySpec.time.anchor, 'data_max');

const resolved = resolveQuerySpecTime(plan.querySpec, {
  anchor: { year: 2026, month: 3 },
});

assert.equal(resolved.time.resolvedStart, '2025-01');
assert.equal(resolved.time.resolvedEnd, '2026-03');
assert.equal(resolved.time.periods.length, 15);
assert.equal(resolved.time.label, '2025-01至2026-03');

console.log('relative-time-test ok');
