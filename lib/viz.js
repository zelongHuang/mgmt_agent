function normalizeText(text = '') {
  return String(text || '').replace(/\s+/g, '').trim();
}

const RE = {
  chartNegation: /\u4e0d\u9700\u8981\u56fe|\u4e0d\u8981\u56fe|\u65e0\u9700\u56fe|\u53ea\u8981\u8868|\u53ea\u751f\u6210\u8868|\u4e0d\u751f\u6210\u56fe\u8868/,
  chartWord: /\u56fe|\u56fe\u8868|\u8d8b\u52bf\u56fe|\u67f1\u72b6\u56fe|\u6298\u7ebf\u56fe|\u997c\u56fe|\u6563\u70b9\u56fe/,
  tweakMarker: /\u6a2a\u8f74|\u7eb5\u8f74|\u7ad6\u8f74|\u5750\u6807\u8f74|\u5ea6\u91cf|\u5355\u4f4d|\u523b\u5ea6|\u663e\u793a|\u4ee5.+\u4e3a\u5355\u4f4d|\u7f29\u5c0f|\u653e\u5927|\u8868\u5934|\u884c\u8868\u5934|\u5217\u8868\u5934|\u5ba2\u6237\u540d\u79f0|\u6708\u4efd|\u7ef4\u5ea6|\u5ba2\u6237\u4e3a\u7a7a|\u4e0d\u663e\u793a\u7a7a|\u4e0d\u8981\u7a7a\u503c|\u522b\u90a3\u4e48\u6324|\u592a\u6324|\u770b\u4e0d\u6e05|\u4e0d\u6e05\u695a|\u7a00\u758f|\u62c9\u5f00\u4e00\u70b9/,
  dept: /(\u6cd5\u7fbd|\u70c1\u6cd5|\u70ab\u6cd5|\u91d1\u878d\u4e8b\u4e1a\u90e8|\u963f\u91cc\u4e8b\u4e1a\u90e8|\u5185\u5bb9\u5e73\u53f0\u4e8b\u4e1a\u90e8|\u672c\u5730\u751f\u6d3b\u4e8b\u4e1a\u90e8|\u4eac\u4e1c\u4e8b\u4e1a\u90e8|\u77e5\u8bc6\u4ea7\u6743\u4e8b\u4e1a\u90e8|\u5927\u6e7e\u533a|\u89e3\u51b3\u65b9\u6848\u90e8|\u8dc3\u8fc1)/,
  pie: /\u997c\u56fe|\u5360\u6bd4\u56fe/,
  line: /\u6298\u7ebf\u56fe|\u8d70\u52bf|\u8d8b\u52bf/,
  bar: /\u67f1\u72b6\u56fe|\u67f1\u56fe|\u6761\u5f62\u56fe|\u6392\u540d|\u5bf9\u6bd4\u56fe/,
  table: /\u8868\u683c|\u53ea\u8981\u8868|\u53ea\u751f\u6210\u8868/,
  unitContext: /\u5355\u4f4d|\u523b\u5ea6|\u5ea6\u91cf|\u663e\u793a/,
  rowAxis: /(?:\u884c\u8868\u5934|\u884c\u5934|\u7eb5\u8f74|\u7ad6\u8f74)(?:\u662f|\u4e3a)?([^\uff0c\u3002\uff1b,;\n]+)/,
  colAxis: /(?:\u5217\u8868\u5934|\u5217\u5934|\u6a2a\u8f74)(?:\u662f|\u4e3a)?([^\uff0c\u3002\uff1b,;\n]+)/,
  xMonth: /\u6708\u4efd\u5e94\u8be5\u5728\u56fe\u7684\u6a2a\u5750\u6807\u4e0a\u663e\u793a|\u6a2a\u8f74.*\u6708\u4efd/,
  yCustomer: /\u5ba2\u6237\u540d\u79f0\u5e94\u8be5\u5728\u56fe\u7684\u7eb5\u5750\u6807\u4e0a\u663e\u793a|\u7eb5\u8f74.*\u5ba2\u6237\u540d\u79f0|\u7ad6\u8f74.*\u5ba2\u6237\u540d\u79f0/,
  excludeEmpty: /\u5ba2\u6237\u4e3a\u7a7a\u7684\u4e0d\u663e\u793a|\u4e0d\u663e\u793a\u7a7a\u503c|\u6392\u9664\u7a7a\u503c|\u7a7a\u767d\u4e0d\u663e\u793a/,
  sparseAxis: /\u522b\u90a3\u4e48\u6324|\u592a\u6324|\u523b\u5ea6\u592a\u6324|\u7eb5\u5750\u6807.*\u6324|\u663e\u793a\u7684\u522b\u90a3\u4e48\u6324/,
  blurryAmount: /\u91d1\u989d\u770b\u4e0d\u6e05|\u6570\u503c\u770b\u4e0d\u6e05|\u91d1\u989d\u4e0d\u6e05\u695a|\u523b\u5ea6\u770b\u4e0d\u6e05|\u7eb5\u5750\u6807\u770b\u4e0d\u6e05/,
  changeAction: /\u6539|\u8c03\u6574|\u53d8\u6210|\u6362\u6210|\u7f29\u5c0f|\u653e\u5927|\u6309.+\u5355\u4f4d/,
  chartChar: /\u56fe/,
};

const KNOWN_METRICS = [
  '\u542b\u7a0e\u6536\u5165',
  '\u9500\u552e\u989d',
  '\u6536\u5165',
  '\u6210\u672c',
  '\u6bdb\u5229',
  '\u6bdb\u5229\u6da6',
  '\u6bdb\u5229\u7387',
  '\u51c0\u5229\u6da6',
  '\u51c0\u5229\u7387',
  '\u8fd0\u8425\u6210\u672c',
  '\u7ba1\u7406\u9500\u552e\u8d39\u7528',
  '\u5f8b\u5e08\u6210\u672c',
  '\u524d\u4e94\u5927\u5ba2\u6237\u6536\u5165\u5360\u6bd4',
  '\u8d44\u91d1\u5468\u8f6c\u7387',
  '\u5360\u7528\u8d44\u91d1',
  '\u5e94\u6536\u8d26\u6b3e',
  '\u91d1\u989d',
];

function detectChartType(raw) {
  if (RE.pie.test(raw)) return 'pie';
  if (RE.line.test(raw)) return 'line';
  if (RE.bar.test(raw)) return 'bar';
  if (RE.table.test(raw)) return 'table';
  return undefined;
}

function detectMeasure(raw) {
  for (const metric of KNOWN_METRICS) {
    if (raw.includes(metric)) return metric;
  }
  return undefined;
}

function detectUnit(raw) {
  if (/(10\u4e07|\u5341\u4e07)/.test(raw) && RE.unitContext.test(raw)) {
    return { unit: '\u5341\u4e07', unitValue: 100000 };
  }
  if (/(100\u4e07|\u767e\u4e07)/.test(raw) && RE.unitContext.test(raw)) {
    return { unit: '\u767e\u4e07', unitValue: 1000000 };
  }
  if (/(1000\u4e07|\u5343\u4e07)/.test(raw) && RE.unitContext.test(raw)) {
    return { unit: '\u5343\u4e07', unitValue: 10000000 };
  }
  if (/(1\u4ebf|\u4ebf)/.test(raw) && RE.unitContext.test(raw)) {
    return { unit: '\u4ebf', unitValue: 100000000 };
  }
  if (/(1\u4e07|\u4e07)/.test(raw) && RE.unitContext.test(raw)) {
    return { unit: '\u4e07', unitValue: 10000 };
  }
  return {};
}

function detectScale(raw) {
  if (/\u7f29\u5c0f\u4e00\u534a|50%/.test(raw)) return 0.5;
  if (/\u7f29\u5c0f\u4e00\u4e9b|\u7f29\u5c0f\u4e00\u70b9|\u5c0f\u4e00\u70b9|\u7a0d\u5fae\u7f29\u5c0f/.test(raw)) return 0.25;
  if (/\u653e\u5927\u4e00\u4e9b|\u653e\u5927\u4e00\u70b9|\u5927\u4e00\u70b9|\u7a0d\u5fae\u653e\u5927/.test(raw)) return 2;
  const shrinkPct = raw.match(/\u7f29\u5c0f\s*(\d+(?:\.\d+)?)\s*%/);
  if (shrinkPct) return 1 - Number(shrinkPct[1]) / 100;
  const enlargePct = raw.match(/\u653e\u5927\s*(\d+(?:\.\d+)?)\s*%/);
  if (enlargePct) return 1 + Number(enlargePct[1]) / 100;
  return undefined;
}

function detectDimensions(raw) {
  const result = {};
  const rowMatch = raw.match(RE.rowAxis);
  const colMatch = raw.match(RE.colAxis);
  if (rowMatch) {
    result.rowDim = rowMatch[1].trim().replace(/^\u7684/, '');
    result.yAxis = result.rowDim;
  }
  if (colMatch) {
    result.colDim = colMatch[1].trim().replace(/^\u7684/, '');
    result.xAxis = result.colDim;
  }
  if (!result.xAxis && RE.xMonth.test(raw)) {
    result.xAxis = '\u6708\u4efd';
    result.colDim = '\u6708\u4efd';
  }
  if (!result.yAxis && RE.yCustomer.test(raw)) {
    result.yAxis = '\u5ba2\u6237\u540d\u79f0';
    result.rowDim = '\u5ba2\u6237\u540d\u79f0';
  }
  return result;
}

function detectFilter(raw) {
  const direct = raw.match(RE.dept);
  if (direct) return { type: 'dept', value: direct[1] };
  return undefined;
}

function detectReadability(raw) {
  const readability = {
    sparseTicks: false,
    expandChartHeight: false,
    intent: undefined,
  };
  if (RE.sparseAxis.test(raw)) {
    readability.sparseTicks = true;
    readability.expandChartHeight = true;
    readability.intent = 'sparser-axis';
  }
  if (RE.blurryAmount.test(raw)) {
    readability.sparseTicks = true;
    readability.expandChartHeight = true;
    readability.intent = readability.intent || 'improve-readability';
  }
  return readability;
}

export function parseVizIntent(question) {
  const raw = String(question || '');
  const normalized = normalizeText(raw);
  const hasChartContext = RE.chartWord.test(raw);
  const isVizTweak = RE.tweakMarker.test(raw) || (hasChartContext && RE.changeAction.test(raw));
  if (!isVizTweak) return { isVizTweak: false };

  const spec = {
    isVizTweak: true,
    chartType: detectChartType(raw),
    tableOnly: RE.chartNegation.test(raw),
    excludeEmpty: RE.excludeEmpty.test(raw),
  };

  Object.assign(spec, detectDimensions(raw));

  const measure = detectMeasure(raw);
  if (measure) spec.measure = measure;

  const unit = detectUnit(raw);
  if (unit.unit) {
    spec.unit = unit.unit;
    spec.unitValue = unit.unitValue;
  }

  const scale = detectScale(raw);
  if (scale !== undefined) spec.scale = scale;

  const filter = detectFilter(raw);
  if (filter) spec.filter = filter;

  const readability = detectReadability(raw);
  if (readability.intent) {
    spec.readabilityIntent = readability.intent;
    spec.sparseTicks = readability.sparseTicks;
    spec.expandChartHeight = readability.expandChartHeight;
  }

  if (spec.tableOnly) spec.chartType = 'table';
  if (!spec.chartType && hasChartContext) spec.chartType = 'line';
  if (!spec.chartType && RE.chartChar.test(normalized)) spec.chartType = 'line';

  return spec;
}

export function buildVizInstruction(spec) {
  if (!spec || !spec.isVizTweak) return '';
  const parts = [];
  if (spec.chartType) parts.push(`图表类型优先为“${spec.chartType}”`);
  if (spec.rowDim || spec.yAxis) parts.push(`行/纵向维度为“${spec.rowDim || spec.yAxis}”`);
  if (spec.colDim || spec.xAxis) parts.push(`列/横向维度为“${spec.colDim || spec.xAxis}”`);
  if (spec.measure) parts.push(`数值指标为“${spec.measure}”`);
  if (spec.unit && spec.unitValue) parts.push(`金额原值返回，前端按“${spec.unit}”单位显示（除数 ${spec.unitValue}）`);
  if (!spec.unit && spec.scale !== undefined) parts.push(`图表金额显示比例调整为 ${spec.scale}`);
  if (spec.filter?.type === 'dept') parts.push(`过滤部门为“${spec.filter.value}”`);
  if (spec.sparseTicks) parts.push('纵轴刻度尽量稀疏，避免挤在一起');
  if (spec.expandChartHeight) parts.push('图面高度适当增加，提升可读性');
  if (spec.excludeEmpty) parts.push('排除空值或空客户');
  if (spec.tableOnly) parts.push('如果用户说不要图，则只返回表格');
  return parts.length ? `\n【可视化要求】${parts.join('；')}。` : '';
}

export default {
  parseVizIntent,
  buildVizInstruction,
};
