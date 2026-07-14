/**
 * Audit Logger — Full-chain audit logging with alerting
 *
 * Wraps the existing `audit_logs` table and extends it with:
 *   - session_id, action, severity columns (added lazily)
 *   - Auth-event logging (logAuth)
 *   - Security-alert logging + detection (logAlert, checkAlerts)
 *   - Archiving of old logs
 *   - Summary statistics
 *
 * @module lib/audit-logger
 */

// ============================================================
// Constants
// ============================================================

/** Actions recorded in audit_logs.action */
const ACTION = {
  QUERY: 'query',
  AUTH: 'auth',
  ALERT: 'alert',
  EXPORT: 'export',
};

/** Severity levels recorded in audit_logs.severity */
const SEVERITY = {
  INFO: 'info',
  WARNING: 'warning',
  CRITICAL: 'critical',
};

/** Logs older than this many days are archived. */
const ARCHIVE_AGE_DAYS = 180;

/** Window for "3+ failures in 5 minutes" rule. */
const FAIL_WINDOW_MS = 5 * 60 * 1000;
/** Threshold for query-failure alerts. */
const FAIL_QUERY_THRESHOLD = 3;
/** Threshold for auth-failure alerts. */
const FAIL_AUTH_THRESHOLD = 5;

// ============================================================
// Column migration helper
// ============================================================

/**
 * Lazily add columns to audit_logs that the original schema didn't have.
 * SQLite doesn't support ADD COLUMN IF NOT EXISTS, so we check pragma first.
 *
 * @param {object} db - DB adapter.
 */
async function ensureColumns(db) {
  if (db.type !== 'sqlite') return;
  try {
    const cols = db.prepare('PRAGMA table_info(audit_logs)').all();
    const names = new Set(cols.map(c => c.name));
    if (!names.has('session_id')) {
      db.exec('ALTER TABLE audit_logs ADD COLUMN session_id TEXT');
    }
    if (!names.has('action')) {
      db.exec('ALTER TABLE audit_logs ADD COLUMN action TEXT');
    }
    if (!names.has('severity')) {
      db.exec('ALTER TABLE audit_logs ADD COLUMN severity TEXT');
    }
  } catch (e) {
    // Non-fatal: the table may not exist yet, or the adapter doesn't support
    // pragma. Logging will still work with the base columns.
  }
}

// ============================================================
// Factory
// ============================================================

/**
 * Create an audit logger bound to a DB adapter.
 *
 * @param {object} db - DB adapter from db/adapter.js.
 * @returns {Promise<{logQuery, logAuth, logAlert, checkAlerts, archive, getStats}>}
 */
export async function createAuditLogger(db) {
  await ensureColumns(db);

  /**
   * Format a Date as a SQLite-compatible timestamp string (YYYY-MM-DD HH:MM:SS).
   * @param {Date} [d]
   * @returns {string}
   */
  function sqliteNow(d = new Date()) {
    return d.toISOString().slice(0, 19).replace('T', ' ');
  }

  // ----------------------------------------------------------
  // Internal: insert a row into audit_logs
  // ----------------------------------------------------------
  function insertRow(fields) {
    // For MySQL: only use columns that exist in the base audit_logs table
    // Base columns (always exist): user_id, question, generated_sql, executed_sql, row_count, execution_time_ms, status, error_message, ip, created_at
    // Extended columns (SQLite only): session_id, action, severity
    const isMysql = db.type === 'mysql';
    const cols = isMysql
      ? ['user_id', 'question', 'generated_sql', 'executed_sql', 'row_count', 'execution_time_ms', 'status', 'error_message', 'ip', 'created_at']
      : ['user_id', 'session_id', 'question', 'generated_sql', 'executed_sql', 'row_count', 'execution_time_ms', 'status', 'error_message', 'ip', 'action', 'severity', 'created_at'];
    const placeholders = cols.map(() => '?').join(', ');
    const values = cols.map(c => {
      if (c === 'created_at') return fields[c] || sqliteNow();
      return fields[c] ?? null;
    });
    try {
      db.prepare(
        `INSERT INTO audit_logs (${cols.join(', ')}) VALUES (${placeholders})`
      ).run(...values);
    } catch (e) {
      // Fallback: insert with the minimum guaranteed columns
      try {
        db.prepare(
          `INSERT INTO audit_logs (user_id, question, status, ip, created_at) VALUES (?, ?, ?, ?, ?)`
        ).run(fields.user_id || '', fields.question || '', fields.status || 'error', fields.ip || '', sqliteNow());
      } catch (_) { /* swallow — logging must never throw */ }
    }
  }

  // ----------------------------------------------------------
  // logQuery
  // ----------------------------------------------------------
  /**
   * Log a query event.
   *
   * @param {object} p
   * @param {string} p.userId
   * @param {string} [p.sessionId]
   * @param {string} [p.question]
   * @param {string} [p.generatedSql]
   * @param {string} [p.executedSql]
   * @param {number} [p.rowCount]
   * @param {number} [p.executionTimeMs]
   * @param {string} [p.status]   'success' | 'sql_rejected' | 'execution_error' | ...
   * @param {string} [p.errorMessage]
   * @param {string} [p.ip]
   */
  function logQuery(p) {
    const failed = p.status && p.status !== 'success';
    insertRow({
      user_id: p.userId,
      session_id: p.sessionId,
      question: p.question,
      generated_sql: p.generatedSql,
      executed_sql: p.executedSql,
      row_count: p.rowCount ?? 0,
      execution_time_ms: p.executionTimeMs ?? 0,
      status: p.status || 'success',
      error_message: p.errorMessage,
      ip: p.ip,
      action: ACTION.QUERY,
      severity: failed ? SEVERITY.WARNING : SEVERITY.INFO,
    });

    // Auto-alert on blacklist hits
    if (p.status === 'sql_rejected' && p.errorMessage) {
      logAlert({
        type: 'blacklist_hit',
        severity: SEVERITY.CRITICAL,
        message: `SQL rejected for user ${p.userId}: ${p.errorMessage}`,
        details: { ip: p.ip, sql: p.generatedSql },
      });
    }
  }

  // ----------------------------------------------------------
  // logAuth
  // ----------------------------------------------------------
  /**
   * Log an authentication event.
   *
   * @param {object} p
   * @param {string} p.userId
   * @param {string} p.action  e.g. 'login' | 'logout'
   * @param {boolean} p.success
   * @param {string} [p.ip]
   */
  function logAuth(p) {
    insertRow({
      user_id: p.userId,
      question: `[auth] ${p.action}`,
      status: p.success ? 'success' : 'auth_failed',
      ip: p.ip,
      action: ACTION.AUTH,
      severity: p.success ? SEVERITY.INFO : SEVERITY.WARNING,
    });
  }

  // ----------------------------------------------------------
  // logAlert
  // ----------------------------------------------------------
  /**
   * Record a security alert.
   *
   * @param {object} p
   * @param {string} p.type
   * @param {string} p.severity  'info' | 'warning' | 'critical'
   * @param {string} p.message
   * @param {object} [p.details]
   */
  function logAlert(p) {
    insertRow({
      user_id: 'system',
      question: `[alert] ${p.type}`,
      status: 'alert',
      error_message: p.message,
      action: ACTION.ALERT,
      severity: p.severity || SEVERITY.WARNING,
    });
  }

  // ----------------------------------------------------------
  // checkAlerts
  // ----------------------------------------------------------
  /**
   * Scan recent logs and return active alerts.
   *   - 3+ failed queries from same IP in 5 min → warning
   *   - 5+ auth failures from same IP → critical
   *   - any blacklist hit → critical
   *
   * @returns {Array<{type: string, severity: string, message: string, ip?: string}>}
   */
  function checkAlerts() {
    const alerts = [];
    const since = sqliteNow(new Date(Date.now() - FAIL_WINDOW_MS));

    // Failed queries by IP
    try {
      const fails = db.prepare(
        `SELECT ip, COUNT(*) AS c FROM audit_logs
         WHERE action = ? AND status != 'success' AND ip IS NOT NULL
           AND created_at >= ?
         GROUP BY ip HAVING c >= ?`
      ).all(ACTION.QUERY, since, FAIL_QUERY_THRESHOLD);

      for (const f of fails) {
        alerts.push({
          type: 'query_failures',
          severity: SEVERITY.WARNING,
          message: `${f.c} 次查询失败来自 IP ${f.ip} (5分钟内)`,
          ip: f.ip,
        });
      }
    } catch (_) {}

    // Auth failures by IP
    try {
      const authFails = db.prepare(
        `SELECT ip, COUNT(*) AS c FROM audit_logs
         WHERE action = ? AND status = 'auth_failed' AND ip IS NOT NULL
           AND created_at >= ?
         GROUP BY ip HAVING c >= ?`
      ).all(ACTION.AUTH, since, FAIL_AUTH_THRESHOLD);

      for (const f of authFails) {
        alerts.push({
          type: 'auth_lockout',
          severity: SEVERITY.CRITICAL,
          message: `${f.c} 次认证失败来自 IP ${f.ip}，应触发锁定`,
          ip: f.ip,
        });
      }
    } catch (_) {}

    // Blacklist hits (critical)
    try {
      const bl = db.prepare(
        `SELECT ip, error_message FROM audit_logs
         WHERE action = ? AND status = 'alert' AND severity = ?
           AND created_at >= ?`
      ).all(ACTION.ALERT, SEVERITY.CRITICAL, since);

      for (const b of bl) {
        alerts.push({
          type: 'blacklist_hit',
          severity: SEVERITY.CRITICAL,
          message: b.error_message || '黑名单命中',
          ip: b.ip,
        });
      }
    } catch (_) {}

    return alerts;
  }

  // ----------------------------------------------------------
  // archive
  // ----------------------------------------------------------
  /**
   * Move logs older than ARCHIVE_AGE_DAYS into audit_logs_archive.
   */
  function archive() {
    const cutoff = sqliteNow(new Date(Date.now() - ARCHIVE_AGE_DAYS * 86400 * 1000));
    try {
      db.exec(`
        CREATE TABLE IF NOT EXISTS audit_logs_archive AS
        SELECT * FROM audit_logs WHERE 1=0
      `);
    } catch (_) {}
    try {
      db.prepare(
        `INSERT INTO audit_logs_archive
         SELECT * FROM audit_logs WHERE created_at < ?`
      ).run(cutoff);
      db.prepare(`DELETE FROM audit_logs WHERE created_at < ?`).run(cutoff);
    } catch (_) {}
  }

  // ----------------------------------------------------------
  // getStats
  // ----------------------------------------------------------
  /**
   * Return summary statistics for a date range.
   *
   * @param {object} [p]
   * @param {string} [p.startDate]  ISO date string.
   * @param {string} [p.endDate]
   * @returns {{totalQueries, successfulQueries, failedQueries, authEvents, authFailures, alerts, criticalAlerts, avgExecutionTimeMs}}
   */
  function getStats(p = {}) {
    const start = p.startDate || '1970-01-01 00:00:00';
    const end = p.endDate || sqliteNow();
    const base = `WHERE created_at >= ? AND created_at <= ?`;

    const safe = (sql, ...args) => {
      try { return db.prepare(sql).get(...args); } catch (_) { return {}; }
    };

    const total = safe(`SELECT COUNT(*) AS c FROM audit_logs ${base} AND action = ?`, start, end, ACTION.QUERY) || {};
    const ok = safe(`SELECT COUNT(*) AS c FROM audit_logs ${base} AND action = ? AND status = 'success'`, start, end, ACTION.QUERY) || {};
    const fail = safe(`SELECT COUNT(*) AS c FROM audit_logs ${base} AND action = ? AND status != 'success'`, start, end, ACTION.QUERY) || {};
    const auth = safe(`SELECT COUNT(*) AS c FROM audit_logs ${base} AND action = ?`, start, end, ACTION.AUTH) || {};
    const authFail = safe(`SELECT COUNT(*) AS c FROM audit_logs ${base} AND action = ? AND status = 'auth_failed'`, start, end, ACTION.AUTH) || {};
    const alerts = safe(`SELECT COUNT(*) AS c FROM audit_logs ${base} AND action = ?`, start, end, ACTION.ALERT) || {};
    const critAlerts = safe(`SELECT COUNT(*) AS c FROM audit_logs ${base} AND action = ? AND severity = ?`, start, end, ACTION.ALERT, SEVERITY.CRITICAL) || {};
    const avgTime = safe(`SELECT AVG(execution_time_ms) AS v FROM audit_logs ${base} AND action = ?`, start, end, ACTION.QUERY) || {};

    return {
      totalQueries: total.c || 0,
      successfulQueries: ok.c || 0,
      failedQueries: fail.c || 0,
      authEvents: auth.c || 0,
      authFailures: authFail.c || 0,
      alerts: alerts.c || 0,
      criticalAlerts: critAlerts.c || 0,
      avgExecutionTimeMs: Math.round(Number(avgTime.v) || 0),
    };
  }

  return { logQuery, logAuth, logAlert, checkAlerts, archive, getStats };
}

export default { createAuditLogger };
