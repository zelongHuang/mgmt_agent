function text(value = '') {
  return String(value || '');
}

const RE = {
  compareWord: /\u5bf9\u6bd4|\u76f8\u6bd4|\u6bd4\u8f83/,
  yoy: /\u540c\u6bd4|\u53bb\u5e74\u540c\u671f|\u4e0a\u5e74\u540c\u671f|\u4e0e20\d{2}\u5e74\u540c\u671f|\u8f83\u4e0a\u5e74\u540c\u671f|\u548c\u53bb\u5e74\u540c\u671f/,
  mom: /\u73af\u6bd4|\u8f83\u4e0a\u6708|\u4e0e\u4e0a\u671f\u76f8\u6bd4|\u4e0e\u4e0a\u4e2a\u6708\u76f8\u6bd4|\u8f83\u4e0a\u671f/,
  difference: /\u5dee\u503c|\u76f8\u5dee|\u589e\u52a0\u989d|\u51cf\u5c11\u989d|\u589e\u51cf/,
  growth: /\u589e\u957f\u7387|\u53d8\u5316\u7387|\u589e\u5e45|\u964d\u5e45/,
  explicitPeriodPair: /(20\d{2}).*(20\d{2})|Q[1-4].*Q[1-4]/i,
  totalHints: /\u5408\u8ba1|\u603b\u8ba1|\u7d2f\u8ba1|\u603b\u7684|\u603b\u989d/,
};

export function resolveComparisonSemantics({
  question = '',
  departments = [],
  metrics = [],
  time = {},
} = {}) {
  const q = text(question);
  const hasCompareWord = RE.compareWord.test(q) || RE.yoy.test(q) || RE.mom.test(q);
  const needDifference = RE.difference.test(q);
  const needGrowthRate = RE.growth.test(q);

  let axis = 'none';
  let mode = 'none';
  let ambiguous = false;
  const reasons = [];

  if (RE.yoy.test(q)) {
    axis = 'period';
    mode = 'year_over_year';
    reasons.push('explicit-yoy');
  } else if (RE.mom.test(q)) {
    axis = 'period';
    mode = 'month_over_month';
    reasons.push('explicit-mom');
  } else if (hasCompareWord && departments.length >= 2) {
    axis = 'entity';
    mode = 'side_by_side';
    reasons.push('multi-entity-compare');
  } else if (hasCompareWord && RE.explicitPeriodPair.test(q)) {
    axis = 'period';
    mode = 'side_by_side';
    reasons.push('explicit-period-pair');
  } else if (hasCompareWord && departments.length === 1 && metrics.length >= 2) {
    axis = 'metric';
    mode = 'trend';
    reasons.push('single-entity-multi-metric-compare');
  } else if (hasCompareWord && metrics.length <= 1) {
    ambiguous = true;
    reasons.push('compare-object-missing');
  }

  const differenceMode = needDifference
    ? (metrics.length && metrics.every((metric) => /\u7387|\u5360\u6bd4/.test(String(metric))) ? 'percentage_point' : 'amount')
    : 'none';

  return {
    axis,
    mode,
    needDifference,
    needGrowthRate,
    differenceMode,
    comparePeriodsRequired: axis === 'period',
    ambiguous,
    hasCompareWord,
    reasons,
    type:
      axis === 'period' && mode === 'year_over_year' ? 'yoy'
        : axis === 'period' && mode === 'month_over_month' ? 'mom'
          : axis === 'period' ? 'period'
            : axis === 'metric' ? 'metric'
              : axis === 'entity' ? 'entity'
                : null,
  };
}

export default {
  resolveComparisonSemantics,
};
