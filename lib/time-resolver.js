function padMonth(month) {
  return String(month).padStart(2, '0');
}

export function buildRelativeMonthPeriods(endYear, endMonth, monthCount) {
  const periods = [];
  let year = Number(endYear);
  let month = Number(endMonth);
  for (let i = 0; i < Number(monthCount || 0); i += 1) {
    periods.push(`${year}-${padMonth(month)}`);
    month -= 1;
    if (month < 1) {
      month = 12;
      year -= 1;
    }
  }
  return periods.reverse();
}

export function resolveQuerySpecTime(querySpec, { anchor } = {}) {
  if (!querySpec?.time) return querySpec;
  const next = JSON.parse(JSON.stringify(querySpec));
  const time = next.time;

  if (time.mode !== 'relative' || !time.relativeCount) {
    return next;
  }

  const resolvedAnchor = anchor || null;
  if (!resolvedAnchor?.year || !resolvedAnchor?.month) {
    time.anchor = time.anchor || 'data_max';
    return next;
  }

  const periods = buildRelativeMonthPeriods(resolvedAnchor.year, resolvedAnchor.month, time.relativeCount);
  time.anchor = time.anchor || 'data_max';
  time.resolvedStart = periods[0] || null;
  time.resolvedEnd = periods[periods.length - 1] || null;
  time.start = time.resolvedStart;
  time.end = time.resolvedEnd;
  time.periods = periods;
  time.label = `${time.resolvedStart}至${time.resolvedEnd}`;
  return next;
}

export default {
  buildRelativeMonthPeriods,
  resolveQuerySpecTime,
};
