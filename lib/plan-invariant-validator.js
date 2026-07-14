export function validatePlanInvariants({
  basePlan = null,
  finalPlan = null,
} = {}) {
  const violations = [];
  if (!basePlan || !finalPlan) {
    return { ok: true, violations };
  }

  const baseDepartments = JSON.stringify(basePlan.scope?.departments || []);
  const finalDepartments = JSON.stringify(finalPlan.scope?.departments || []);
  if (baseDepartments !== finalDepartments) {
    violations.push('department-changed-after-operator');
  }

  const baseMetrics = JSON.stringify(basePlan.metrics || []);
  const finalMetrics = JSON.stringify(finalPlan.metrics || []);
  if (baseMetrics !== finalMetrics) {
    violations.push('metrics-changed-after-operator');
  }

  const baseRelative = basePlan.time?.relativeMonthCount ?? null;
  const finalRelative = finalPlan.time?.relativeMonthCount ?? null;
  if (baseRelative !== finalRelative) {
    violations.push('relative-time-changed-after-operator');
  }

  const basePeriods = JSON.stringify(basePlan.time?.periods || []);
  const finalPeriods = JSON.stringify(finalPlan.time?.periods || []);
  if (basePeriods !== finalPeriods && !(basePlan.time?.relativeMonthCount || finalPlan.time?.relativeMonthCount)) {
    violations.push('periods-changed-after-operator');
  }

  if (finalPlan.comparison?.axis !== 'period' && finalPlan.comparison?.comparePeriodsRequired) {
    violations.push('non-period-comparison-cannot-require-compare-period');
  }

  return {
    ok: violations.length === 0,
    violations,
  };
}

export default {
  validatePlanInvariants,
};
