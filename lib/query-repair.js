import {
  getMetricCatalog,
  getMetricByCode,
  getMetricByName,
  getSemanticModel,
} from './financial-knowledge-base.js';

function normalizeText(text = '') {
  return String(text || '').replace(/[\s`"'[\].]/g, '').toLowerCase();
}

function escapeRegExp(text = '') {
  return String(text || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function pushRepairHistory(history, entry) {
  if (!Array.isArray(history)) return;
  history.push({
    reason: entry.reason || '',
    before: entry.before || '',
    after: entry.after || '',
  });
}

function parseMissingColumn(message = '') {
  return message.match(/Unknown column ['`"]?([^'"`\s]+)['`"]?/i)?.[1]
    || message.match(/no such column:\s*([^\s]+)/i)?.[1]
    || null;
}

function parseMissingTable(message = '') {
  return message.match(/no such table:\s*([^\s]+)/i)?.[1]
    || message.match(/Table ['`"]?(?:[^'"`]+\.)?([^'"`\s]+)['`"]? doesn't exist/i)?.[1]
    || null;
}

function parseMissingFunction(message = '') {
  return message.match(/no such function:\s*([^\s]+)/i)?.[1]
    || null;
}

function detectMetricByIdentifier(identifier = '') {
  const normalized = normalizeText(identifier);
  if (!normalized) return null;
  for (const metric of getMetricCatalog()) {
    const candidates = [
      metric.metric_code,
      metric.metric_name,
      ...(metric.aliases || []),
      ...(metric.children_metrics || []),
    ];
    if (candidates.some((candidate) => normalizeText(candidate) === normalized)) {
      return metric;
    }
  }
  return getMetricByCode(identifier) || getMetricByName(identifier);
}

export function classifySqlError(error) {
  const message = String(error?.message || error || '').trim();
  if (/timeout|timed out|aborted due to timeout|ETIMEDOUT/i.test(message)) {
    return {
      type: 'timeout',
      identifier: null,
      message,
      reason: 'database timeout',
    };
  }
  const column = parseMissingColumn(message);
  if (column) {
    const metric = detectMetricByIdentifier(column);
    return {
      type: metric ? 'metric_missing' : 'field_missing',
      identifier: column,
      message,
      metric,
      reason: metric ? `metric missing: ${metric.metric_code}` : `field missing: ${column}`,
    };
  }

  const table = parseMissingTable(message);
  if (table) {
    return {
      type: 'table_missing',
      identifier: table,
      message,
      reason: `table missing: ${table}`,
    };
  }

  const fn = parseMissingFunction(message);
  if (fn && /^(date_format|year|month|str_to_date)$/i.test(fn)) {
    return {
      type: 'time_condition_error',
      identifier: fn,
      message,
      reason: `time function unsupported: ${fn}`,
    };
  }

  if (/datetime|date|timestamp|strftime|report_month|snapshot_month/i.test(message)) {
    return {
      type: 'time_condition_error',
      identifier: null,
      message,
      reason: 'time condition error',
    };
  }

  return {
    type: 'unknown',
    identifier: null,
    message,
    reason: 'unknown sql execution error',
  };
}

function getAvailableTables(db) {
  try {
    if (typeof db?.getTableCounts === 'function') {
      return db.getTableCounts().map((item) => item.table).filter(Boolean);
    }
  } catch {}
  return [];
}

function buildTableCandidates(analysisContext = {}) {
  const semanticTables = new Set(
    Object.values(getSemanticModel().metrics || {})
      .map((metric) => metric.source_table)
      .filter(Boolean)
  );
  if (analysisContext?.departments?.length) semanticTables.add('mgmt_dwd_management_report_monthly');
  semanticTables.add('management_reports');
  semanticTables.add('mgmt_dwd_financial_statement');
  semanticTables.add('mgmt_dwd_accounts_receivable_detail');
  semanticTables.add('mgmt_bi_department_kpi_monthly');
  return [...semanticTables];
}

function buildFieldCandidates(identifier = '', metric = null) {
  const normalized = normalizeText(identifier);
  const candidates = [];

  if (metric?.source_field) candidates.push(metric.source_field);
  if (metric?.source_table === 'management_reports') candidates.push('value');

  const fallbackMap = new Map([
    ['department', ['dept_analysis', 'dept_name_norm', 'department']],
    ['dept', ['dept_analysis', 'dept_name_norm', 'department']],
    ['month', ['report_month', 'snapshot_month', 'month']],
    ['year', ['report_month', 'snapshot_month', 'year']],
    ['customer', ['customer_name_norm', 'client']],
    ['customername', ['customer_name_norm', 'client']],
    ['companyshortname', ['company_name', 'customer_name_norm']],
    ['receivable', ['receivable_amount']],
    ['amount', ['amount', 'value']],
    ['value', ['value', 'amount']],
  ]);

  for (const [key, values] of fallbackMap.entries()) {
    if (normalized.includes(key)) candidates.push(...values);
  }

  return [...new Set(candidates.filter(Boolean))];
}

function applySimpleReplacement(sql, before, after) {
  const pattern = new RegExp(`\\b${escapeRegExp(before)}\\b`, 'g');
  return sql.replace(pattern, after);
}

function repairSqliteTimeFunctions(sql = '') {
  let nextSql = String(sql || '');
  nextSql = nextSql.replace(/DATE_FORMAT\s*\(\s*([^,]+?)\s*,\s*'%Y-%m'\s*\)/gi, "strftime('%Y-%m', $1)");
  nextSql = nextSql.replace(/DATE_FORMAT\s*\(\s*([^,]+?)\s*,\s*'%Y'\s*\)/gi, "strftime('%Y', $1)");
  nextSql = nextSql.replace(/YEAR\s*\(\s*([^)]+?)\s*\)/gi, "CAST(strftime('%Y', $1) AS INTEGER)");
  nextSql = nextSql.replace(/MONTH\s*\(\s*([^)]+?)\s*\)/gi, "CAST(strftime('%m', $1) AS INTEGER)");
  return nextSql;
}

function looksLikeTimeoutError(error) {
  return /timeout|timed out|aborted due to timeout|ETIMEDOUT/i.test(String(error?.message || error || ''));
}

function optimizeSqlForTimeout(sql = '') {
  let nextSql = String(sql || '');
  nextSql = nextSql.replace(/\s+ORDER\s+BY\s+[\s\S]*?(?=\s+LIMIT\b|$)/i, '');
  nextSql = nextSql.replace(/\s+LIMIT\s+(\d+)/i, (_, limit) => ` LIMIT ${Math.min(Number(limit), 200)}`);
  if (!/\bLIMIT\s+\d+/i.test(nextSql)) nextSql += ' LIMIT 200';
  return nextSql;
}

function buildRepairPrompt({ question, currentSql, analysisContext, classification, repairHistory }) {
  const metric = classification.metric;
  const metricLines = metric
    ? [
        `metric_code=${metric.metric_code}`,
        `metric_name=${metric.metric_name}`,
        `aliases=${(metric.aliases || []).join(', ')}`,
        `source_table=${metric.source_table || ''}`,
        `source_field=${metric.source_field || ''}`,
        `formula=${metric.formula || ''}`,
      ]
    : [];

  const allMetrics = (analysisContext?.metricDefinitions || [])
    .map((item) => `${item.metric_name}:${item.metric_code}`)
    .join('; ');

  return [
    question,
    '',
    '[SQL_REPAIR_CONTEXT]',
    `resolved_question=${analysisContext?.resolvedQuestion || question}`,
    `error_type=${classification.type}`,
    `error_reason=${classification.reason}`,
    `failed_identifier=${classification.identifier || ''}`,
    `failed_sql=${currentSql}`,
    metricLines.length ? `metric_hint=${metricLines.join(' | ')}` : '',
    allMetrics ? `known_metrics=${allMetrics}` : '',
    `repair_history=${JSON.stringify(repairHistory || [])}`,
    'Repair requirements:',
    '1. Return one SELECT statement only.',
    '2. Use the financial knowledge base metric mapping, never invent columns.',
    '3. If a metric is not a direct column, map it to the correct source field or formula.',
    '4. If the current database is sqlite, avoid MySQL-only date functions unless truly supported.',
  ].filter(Boolean).join('\n');
}

function updateAnalysisContext(analysisContext, history, repairedSql) {
  if (!analysisContext) return;
  analysisContext.sql = repairedSql;
  analysisContext.repair_history = history;
  analysisContext.execution = {
    ...(analysisContext.execution || {}),
    repaired: history.length > 0,
    repairAttempts: history.length,
  };
}

async function tryLocalRepair({ db, sql, classification, analysisContext, repairHistory }) {
  if (classification.type === 'timeout') {
    const patchedSql = optimizeSqlForTimeout(sql);
    if (patchedSql !== sql) {
      pushRepairHistory(repairHistory, {
        reason: classification.reason,
        before: sql,
        after: patchedSql,
      });
      updateAnalysisContext(analysisContext, repairHistory, patchedSql);
      return {
        repairedSql: patchedSql,
        strategy: 'timeout-optimize',
      };
    }
  }
  if (classification.type === 'time_condition_error' && db?.type === 'sqlite') {
    const patchedSql = repairSqliteTimeFunctions(sql);
    if (patchedSql !== sql) {
      pushRepairHistory(repairHistory, {
        reason: classification.reason,
        before: sql,
        after: patchedSql,
      });
      updateAnalysisContext(analysisContext, repairHistory, patchedSql);
      return {
        repairedSql: patchedSql,
        strategy: 'local',
      };
    }
  }

  if (classification.type === 'table_missing') {
    const availableTables = getAvailableTables(db);
    const tableCandidates = buildTableCandidates(analysisContext);
    const replacement = tableCandidates.find((candidate) => availableTables.includes(candidate));
    if (replacement && replacement !== classification.identifier) {
      const patchedSql = applySimpleReplacement(sql, classification.identifier, replacement);
      if (patchedSql !== sql) {
        pushRepairHistory(repairHistory, {
          reason: classification.reason,
          before: sql,
          after: patchedSql,
        });
        updateAnalysisContext(analysisContext, repairHistory, patchedSql);
        return {
          repairedSql: patchedSql,
          strategy: 'local',
        };
      }
    }
  }

  if (classification.type === 'field_missing' || classification.type === 'metric_missing') {
    const fieldCandidates = buildFieldCandidates(classification.identifier, classification.metric);
    for (const candidate of fieldCandidates) {
      const patchedSql = applySimpleReplacement(sql, classification.identifier, candidate);
      if (patchedSql === sql) continue;
      pushRepairHistory(repairHistory, {
        reason: classification.reason,
        before: sql,
        after: patchedSql,
      });
      updateAnalysisContext(analysisContext, repairHistory, patchedSql);
      return {
        repairedSql: patchedSql,
        strategy: 'local',
      };
    }
  }

  return null;
}

export async function executeQueryWithRepair({
  db,
  sql,
  analysisContext,
  question,
  validateSql,
  regenerateSql,
  runQuery,
  optimizeSql,
  requestId,
  logger,
  timeoutMs = 45000,
  maxRounds = 3,
} = {}) {
  const repairHistory = Array.isArray(analysisContext?.repair_history)
    ? [...analysisContext.repair_history]
    : [];

  let currentSql = String(sql || '');
  let lastError = null;

  for (let round = 0; round <= maxRounds; round += 1) {
    const safeSql = validateSql(currentSql);
    try {
      const rows = typeof runQuery === 'function'
        ? await runQuery({ sql: safeSql, retryCount: round, requestId, analysisContext, logger, timeoutMs })
        : await db.prepare(safeSql).all();
      updateAnalysisContext(analysisContext, repairHistory, safeSql);
      return {
        success: true,
        sql: safeSql,
        rows,
        repairHistory,
      };
    } catch (error) {
      lastError = error;
      if (round === maxRounds) break;

      const classification = looksLikeTimeoutError(error)
        ? { type: 'timeout', identifier: null, message: String(error?.message || error || ''), reason: 'database timeout' }
        : classifySqlError(error);
      const localRepair = await tryLocalRepair({
        db,
        sql: safeSql,
        classification,
        analysisContext,
        repairHistory,
      });
      if (localRepair?.repairedSql && localRepair.repairedSql !== safeSql) {
        currentSql = localRepair.repairedSql;
        continue;
      }

      if (classification.type === 'timeout' && typeof optimizeSql === 'function') {
        const optimizedSql = await optimizeSql({
          sql: safeSql,
          classification,
          repairHistory,
          analysisContext,
          retryCount: round,
        });
        if (optimizedSql && optimizedSql !== safeSql) {
          pushRepairHistory(repairHistory, {
            reason: classification.reason,
            before: safeSql,
            after: optimizedSql,
          });
          updateAnalysisContext(analysisContext, repairHistory, optimizedSql);
          currentSql = optimizedSql;
          continue;
        }
      }

      if (typeof regenerateSql !== 'function') break;
      const prompt = buildRepairPrompt({
        question,
        currentSql: safeSql,
        analysisContext,
        classification,
        repairHistory,
      });
      const regeneratedSql = await regenerateSql({
        prompt,
        previousSql: safeSql,
        classification,
        repairHistory,
        analysisContext,
      });
      if (!regeneratedSql || regeneratedSql === safeSql) break;

      pushRepairHistory(repairHistory, {
        reason: classification.reason,
        before: safeSql,
        after: regeneratedSql,
      });
      updateAnalysisContext(analysisContext, repairHistory, regeneratedSql);
      currentSql = regeneratedSql;
    }
  }

  updateAnalysisContext(analysisContext, repairHistory, currentSql);
  return {
    success: false,
    sql: currentSql,
    rows: [],
    repairHistory,
    error: lastError,
    classification: classifySqlError(lastError),
  };
}

export default {
  classifySqlError,
  executeQueryWithRepair,
};
