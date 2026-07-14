function toNumber(value) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  const cleaned = String(value).replace(/[%,$\s]/g, '');
  const parsed = Number(cleaned);
  return Number.isFinite(parsed) ? parsed : null;
}

function metricMapFromRows(rows = [], labelKey = '指标') {
  const map = new Map();
  for (const row of rows) {
    const label = row?.[labelKey];
    if (!label) continue;
    map.set(label, row);
  }
  return map;
}

function extractComparisonValues(responsePayload = {}) {
  const columns = Array.isArray(responsePayload.columns) ? responsePayload.columns.map((col) => col.key || col.label) : [];
  const periodColumns = columns.filter((key) => key && key !== '指标' && key !== 'difference' && key !== '差值' && key !== '增减');
  if (periodColumns.length < 2) return null;

  const rowsByMetric = metricMapFromRows(responsePayload.rows || []);
  const salesRow = rowsByMetric.get('销售额') || rowsByMetric.get('收入');
  const costRow = rowsByMetric.get('成本');
  const grossProfitRow = rowsByMetric.get('毛利') || rowsByMetric.get('毛利润');
  const grossRateRow = rowsByMetric.get('毛利率');
  const operationCostRow = rowsByMetric.get('运营成本');
  const expenseRow = rowsByMetric.get('管理销售费用');
  const netProfitRow = rowsByMetric.get('净利润');
  const netRateRow = rowsByMetric.get('净利润率');

  const currentKey = periodColumns[0];
  const compareKey = periodColumns[1];

  return {
    currentKey,
    compareKey,
    salesCurrent: toNumber(salesRow?.[currentKey]),
    salesCompare: toNumber(salesRow?.[compareKey]),
    costCurrent: toNumber(costRow?.[currentKey]),
    costCompare: toNumber(costRow?.[compareKey]),
    grossProfitCurrent: toNumber(grossProfitRow?.[currentKey]),
    grossProfitCompare: toNumber(grossProfitRow?.[compareKey]),
    grossRateCurrent: toNumber(grossRateRow?.[currentKey]),
    grossRateCompare: toNumber(grossRateRow?.[compareKey]),
    operationCostCurrent: toNumber(operationCostRow?.[currentKey]),
    operationCostCompare: toNumber(operationCostRow?.[compareKey]),
    expenseCurrent: toNumber(expenseRow?.[currentKey]),
    expenseCompare: toNumber(expenseRow?.[compareKey]),
    netProfitCurrent: toNumber(netProfitRow?.[currentKey]),
    netProfitCompare: toNumber(netProfitRow?.[compareKey]),
    netRateCurrent: toNumber(netRateRow?.[currentKey]),
    netRateCompare: toNumber(netRateRow?.[compareKey]),
  };
}

function pctChange(current, compare) {
  if (current === null || compare === null || compare === 0) return null;
  return (current - compare) / Math.abs(compare);
}

export function evaluateFinancialRules(analysisContext, responsePayload) {
  const findings = [];
  const ruleHits = [];

  if (analysisContext?.comparison?.type && responsePayload?.rows?.length) {
    const values = extractComparisonValues(responsePayload);
    if (values) {
      const revenueGrowth = pctChange(values.salesCurrent, values.salesCompare);
      const costGrowth = pctChange(values.costCurrent, values.costCompare);
      const expenseGrowth = pctChange(values.expenseCurrent, values.expenseCompare);
      const netProfitGrowth = pctChange(values.netProfitCurrent, values.netProfitCompare);

      if (revenueGrowth !== null && costGrowth !== null && revenueGrowth > 0 && costGrowth > revenueGrowth) {
        ruleHits.push('cost-growth-faster-than-revenue');
        findings.push('成本增速高于收入增速，利润空间受到挤压。');
      }

      if (
        values.grossRateCurrent !== null &&
        values.grossRateCompare !== null &&
        values.grossRateCurrent < values.grossRateCompare &&
        costGrowth !== null &&
        costGrowth > 0
      ) {
        ruleHits.push('gross-margin-down-with-cost-pressure');
        findings.push('毛利率下降且成本上升，说明成本压力正在削弱毛利能力。');
      }

      if (expenseGrowth !== null && revenueGrowth !== null && expenseGrowth > revenueGrowth) {
        ruleHits.push('period-expense-pressure');
        findings.push('期间费用增速高于收入增速，管理销售费用对利润形成压力。');
      }

      if (revenueGrowth !== null && revenueGrowth > 0 && netProfitGrowth !== null && netProfitGrowth < 0) {
        ruleHits.push('revenue-up-profit-down');
        findings.push('收入增长但净利润下降，建议继续检查成本、运营成本和管理销售费用的变化来源。');
      }
    }
  }

  return {
    findings,
    ruleHits,
  };
}

export default {
  evaluateFinancialRules,
};
