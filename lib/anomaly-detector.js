/**
 * Anomaly Detector — Detects statistical anomalies in financial data
 *
 * Uses 2σ deviation from historical mean to flag unusual metrics.
 * Powers the "smart alerts" feature on the dashboard.
 *
 * @module lib/anomaly-detector
 */

/**
 * Compute mean of numeric array.
 */
function mean(xs) {
  if (!xs || xs.length === 0) return 0;
  return xs.reduce((a, b) => a + b, 0) / xs.length;
}

/**
 * Compute population standard deviation.
 */
function stdDev(xs) {
  if (!xs || xs.length === 0) return 0;
  const m = mean(xs);
  const variance = xs.reduce((a, b) => a + (b - m) ** 2, 0) / xs.length;
  return Math.sqrt(variance);
}

/**
 * Detect anomalies across all companies and key metrics.
 * Compares the latest period against historical mean ± 2σ.
 *
 * @param {object} db - Database adapter
 * @param {object} [opts] - { period, year, limit }
 * @returns {Array} anomaly list sorted by severity
 */
export function detectAnomalies(db, opts = {}) {
  const { period, year, limit = 10 } = opts;

  // Determine latest period if not specified
  let targetYear = year;
  let targetPeriod = period;
  if (!targetYear || !targetPeriod) {
    const latest = db.prepare(
      `SELECT year, period FROM income_statements ORDER BY year DESC, period DESC LIMIT 1`
    ).get();
    if (latest) {
      targetYear = latest.year;
      targetPeriod = latest.period;
    } else {
      return [];
    }
  }

  const anomalies = [];
  const metrics = [
    { table: 'income_statements', col: 'revenue', label: '营业收入', agg: 'SUM', isPct: false },
    { table: 'income_statements', col: 'gross_profit', label: '毛利润', agg: 'SUM', isPct: false },
    { table: 'income_statements', col: 'net_profit', label: '净利润', agg: 'SUM', isPct: false },
    { table: 'income_statements', col: 'operating_expense', label: '营业费用', agg: 'SUM', isPct: false },
    { table: 'balance_sheets', col: 'total_liabilities', label: '总负债', agg: 'AVG', isPct: false },
    { table: 'cash_flows', col: 'operating_cf', label: '经营现金流', agg: 'SUM', isPct: false },
  ];

  const companies = db.prepare('SELECT id, name FROM companies ORDER BY id').all();

  for (const c of companies) {
    for (const m of metrics) {
      // Get historical values (excluding current period)
      const history = db.prepare(
        `SELECT ${m.agg}(${m.col}) AS val FROM ${m.table}
         WHERE company_id = ? AND (year < ? OR (year = ? AND period != ?))
         GROUP BY year, period ORDER BY year, period LIMIT 20`
      ).all(c.id, targetYear, targetYear, targetPeriod);

      const histVals = history.map(h => h.val).filter(v => v !== null && v !== undefined);
      if (histVals.length < 3) continue; // Need at least 3 historical points

      const histMean = mean(histVals);
      const histStd = stdDev(histVals);
      if (histStd === 0) continue;

      // Get current value
      const current = db.prepare(
        `SELECT ${m.agg}(${m.col}) AS val FROM ${m.table}
         WHERE company_id = ? AND year = ? AND period = ?`
      ).get(c.id, targetYear, targetPeriod);

      if (!current || current.val === null || current.val === undefined) continue;

      const zScore = (current.val - histMean) / histStd;
      const absZ = Math.abs(zScore);

      // Only flag if |z| > 2
      if (absZ > 2) {
        const deviation = ((current.val - histMean) / Math.abs(histMean)) * 100;
        anomalies.push({
          company: c.name,
          companyId: c.id,
          metric: m.label,
          column: m.col,
          current: Math.round(current.val),
          historicalAvg: Math.round(histMean),
          zScore: Math.round(zScore * 100) / 100,
          deviationPct: Math.round(deviation * 10) / 10,
          direction: zScore > 0 ? '上升' : '下降',
          severity: absZ > 3 ? 'critical' : 'warning',
          period: targetPeriod,
          year: targetYear,
        });
      }
    }
  }

  // Also check management_reports anomalies
  try {
    const depts = db.prepare('SELECT DISTINCT department FROM management_reports').all();
    const cats = db.prepare("SELECT DISTINCT category FROM management_reports WHERE category LIKE '%率%' OR category LIKE '%占比%'").all();

    for (const d of depts) {
      for (const cat of cats) {
        const history = db.prepare(
          `SELECT AVG(value) AS val FROM management_reports
           WHERE department = ? AND category = ? AND year = ?
           GROUP BY month ORDER BY month LIMIT 12`
        ).all(d.department, cat.category, targetYear - 1);

        const histVals = history.map(h => h.val).filter(v => v !== null);
        if (histVals.length < 3) continue;

        const histMean = mean(histVals);
        const histStd = stdDev(histVals);
        if (histStd === 0) continue;

        const current = db.prepare(
          `SELECT AVG(value) AS val FROM management_reports
           WHERE department = ? AND category = ? AND year = ? GROUP BY month
           ORDER BY month DESC LIMIT 1`
        ).get(d.department, cat.category, targetYear);

        if (!current || current.val === null) continue;

        const zScore = (current.val - histMean) / histStd;
        if (Math.abs(zScore) > 2) {
          anomalies.push({
            company: d.department,
            companyId: 0,
            metric: cat.category,
            column: 'value',
            current: Math.round(current.val * 100) / 100,
            historicalAvg: Math.round(histMean * 100) / 100,
            zScore: Math.round(zScore * 100) / 100,
            deviationPct: Math.round(((current.val - histMean) / Math.abs(histMean)) * 1000) / 10,
            direction: zScore > 0 ? '上升' : '下降',
            severity: Math.abs(zScore) > 3 ? 'critical' : 'warning',
            period: targetPeriod,
            year: targetYear,
          });
        }
      }
    }
  } catch (e) {
    // management_reports might not have data
  }

  // Sort by severity (critical first), then by |zScore|
  anomalies.sort((a, b) => {
    if (a.severity !== b.severity) return a.severity === 'critical' ? -1 : 1;
    return Math.abs(b.zScore) - Math.abs(a.zScore);
  });

  return anomalies.slice(0, limit);
}
