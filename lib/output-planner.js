import { resolveComparisonSemantics } from './comparison-resolver.js';
import { resolveTimeGrain } from './time-grain-resolver.js';

function text(value = '') {
  return String(value || '');
}

export function inferAnalysisType(question, deterministicIntent, context = {}) {
  const comparison = context.comparison || resolveComparisonSemantics({
    question,
    departments: context.departments || [],
    metrics: context.metrics || [],
    time: context.time || {},
  });
  const grain = context.timeGrain || resolveTimeGrain({
    question,
    time: context.time || {},
    metrics: context.metrics || [],
    comparison,
  });

  if (comparison.axis === 'period') return 'comparison';
  if (comparison.axis === 'metric' && grain.grain === 'month') return 'trend';
  if (/month-metric-table|month-metric-rows/.test(deterministicIntent?.kind || '') && grain.grain === 'month') return 'trend';
  if (grain.baseType === 'trend') return 'trend';
  if (/\u5360\u6bd4|\u7ed3\u6784|\u6784\u6210/.test(text(question))) return 'composition';
  if (/\u77e9\u9635|\u5206\u6790\u8868|\u5217\u8868\u5934|\u884c\u8868\u5934/.test(text(question))) return 'matrix';
  return 'summary';
}

export function inferComparisonMeta(question, context = {}) {
  return resolveComparisonSemantics({
    question,
    departments: context.departments || [],
    metrics: context.metrics || [],
    time: context.time || {},
  });
}

export function inferOutputLayout(question, deterministicIntent, analysisType, context = {}) {
  const q = text(question);
  const comparison = context.comparison || inferComparisonMeta(question, context);
  const timeGrain = context.timeGrain || resolveTimeGrain({
    question,
    time: context.time || {},
    metrics: context.metrics || [],
    comparison,
  });
  const explicitMetricMonthTable = /\u884c\u8868\u5934.*\u6307\u6807|\u5217\u8868\u5934.*\u6708\u4efd|\u6a2a\u8f74.*\u6708\u4efd|\u7ad6\u8f74.*\u6307\u6807/.test(q);

  if (explicitMetricMonthTable) {
    return {
      layout: 'metric_row_period_column',
      rowDimension: 'metric',
      columnDimension: 'period',
      chartType: 'table',
    };
  }

  if (comparison.axis === 'metric' && timeGrain.grain === 'month') {
    return {
      layout: 'metric_row_period_column',
      rowDimension: 'metric',
      columnDimension: 'period',
      chartType: /bar|\u67f1\u72b6\u56fe/i.test(q) ? 'bar' : 'line',
    };
  }

  if (deterministicIntent?.kind === 'month-metric-table' || deterministicIntent?.kind === 'month-metric-rows') {
    return {
      layout: 'metric_row_period_column',
      rowDimension: 'metric',
      columnDimension: 'period',
      chartType: 'table',
    };
  }

  if (analysisType === 'comparison') {
    return {
      layout: 'metric_row_period_column',
      rowDimension: 'metric',
      columnDimension: 'period',
      chartType: 'table',
    };
  }

  if (analysisType === 'trend') {
    return {
      layout: 'time_series',
      rowDimension: 'time',
      columnDimension: 'metric',
      chartType: /bar|\u67f1\u72b6\u56fe/i.test(q) ? 'bar' : 'line',
    };
  }

  if (analysisType === 'composition') {
    return {
      layout: 'composition',
      rowDimension: 'entity',
      columnDimension: 'metric',
      chartType: /\u997c\u56fe|pie/i.test(q) ? 'pie' : 'bar',
    };
  }

  return {
    layout: 'summary_table',
    rowDimension: 'entity',
    columnDimension: 'metric',
    chartType: null,
  };
}

export default {
  inferAnalysisType,
  inferComparisonMeta,
  inferOutputLayout,
};
