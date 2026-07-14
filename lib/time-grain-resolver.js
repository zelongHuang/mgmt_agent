function text(value = '') {
  return String(value || '');
}

const RE = {
  relativeMonths: /\u8fd1\s*(\d{1,2})\s*\u4e2a\u6708/,
  monthly: /\u6bcf\u4e2a\u6708|\u9010\u6708|\u6708\u5ea6|\u6309\u6708|\u6bcf\u6708/,
  negatedMonthly: /\u4e0d\u8981\u62c6\u6210\u6bcf\u4e2a\u6708|\u4e0d\u8981\u6309\u6708|\u4e0d\u662f\u6bcf\u4e2a\u6708|\u4e0d\u7528\u9010\u6708/,
  trend: /\u8d8b\u52bf|\u8d70\u52bf|\u53d8\u5316/,
  total: /\u5408\u8ba1|\u603b\u8ba1|\u7d2f\u8ba1|\u603b\u7684|\u603b\u989d/,
};

export function extractRelativeMonthCount(question = '') {
  const q = text(question);
  const match = q.match(RE.relativeMonths);
  if (match) return Number(match[1]);
  if (/\u8fd1\u5341\u4e94\u4e2a\u6708/.test(q)) return 15;
  if (/\u8fd1\u5341\u4e8c\u4e2a\u6708/.test(q)) return 12;
  if (/\u8fd1\u516d\u4e2a\u6708/.test(q)) return 6;
  if (/\u8fd1\u4e09\u4e2a\u6708/.test(q)) return 3;
  return null;
}

export function resolveTimeGrain({
  question = '',
  time = {},
  metrics = [],
  comparison = {},
} = {}) {
  const q = text(question);
  const metricCount = Array.isArray(metrics) ? metrics.length : 0;
  const relativeCount = time?.relativeMonthCount ?? extractRelativeMonthCount(q);
  const negatedMonthly = RE.negatedMonthly.test(q);
  const explicitMonthly = RE.monthly.test(q) && !negatedMonthly;
  const trendWord = RE.trend.test(q);
  const totalWord = RE.total.test(q);

  let baseType = 'summary';
  let grain = 'none';
  const reasons = [];

  if (negatedMonthly) {
    baseType = 'summary';
    grain = 'none';
    reasons.push('negated-monthly');
  } else if (explicitMonthly) {
    baseType = 'trend';
    grain = 'month';
    reasons.push('explicit-monthly');
    if (totalWord) reasons.push('total-column-allowed');
  } else if (totalWord) {
    baseType = 'summary';
    grain = 'none';
    reasons.push('explicit-total');
  } else if (trendWord && (relativeCount || time?.periods?.length > 1)) {
    baseType = 'trend';
    grain = 'month';
    reasons.push('trend-word');
  } else if (comparison?.axis === 'metric' && relativeCount && metricCount >= 2) {
    baseType = 'trend';
    grain = 'month';
    reasons.push('metric-comparison-relative-months');
  } else if (comparison?.axis === 'period') {
    baseType = 'comparison';
    grain = 'month';
    reasons.push('period-comparison');
  } else if (relativeCount && metricCount >= 2) {
    baseType = 'summary';
    grain = 'none';
    reasons.push('relative-summary-default');
  }

  return {
    baseType,
    grain,
    relativeCount,
    explicitMonthly,
    trendWord,
    totalWord,
    reasons,
  };
}

export default {
  extractRelativeMonthCount,
  resolveTimeGrain,
};
