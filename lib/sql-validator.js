/**
 * SQL Validator — AST-level SQL parser and validator
 *
 * Production-grade SQL validation that goes beyond regex blacklisting.
 * Tokenizes SQL, builds a simple AST, and recursively checks for dangerous
 * patterns in subqueries.
 *
 * @module lib/sql-validator
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// ============================================================
// Whitelists
// ============================================================

// 静态兜底表（SQLite 兼容 + 目录缺失时仍可用）
const STATIC_TABLES = [
  // SQLite legacy tables
  'management_reports',
  'companies',
  'income_statements',
  'balance_sheets',
  'cash_flows',
  'audit_logs',
  'account_balances',
  'budget_executions',
  'users',
  'conversations',
  'conversation_messages',
  // MariaDB mgmt_finance 核心表（兜底）
  'mgmt_dwd_management_report_monthly',
  'mgmt_bi_management_monthly_summary',
  'mgmt_bi_department_kpi_monthly',
  'mgmt_bi_financial_overview',
  'mgmt_dwd_financial_statement',
  'mgmt_dwd_collection_monthly',
  'mgmt_dwd_channel_business_annual',
  'mgmt_dwd_channel_business_monthly',
  'mgmt_dwd_headcount_data',
  'mgmt_dwd_accounts_receivable_detail',
  'mgmt_bi_yoy_mom_analysis',
  'mgmt_bi_quarterly_analysis',
  'mgmt_bi_subject_summary_clean',
  'mgmt_bi_headcount_data',
  'mgmt_record_2025_ic_detail',
  'mgmt_dim_date',
  'mgmt_dim_subject_mapping',
  'ar_receivable_snapshot',
  'ar_collection_target',
];

/**
 * 表白名单：优先从 schema_catalog.json（"字段→表→链接"目录记忆）自动载入全部业务真实表名，
 * 以支持多表 JOIN 查询；目录缺失时回退到 STATIC_TABLES，保证服务可启动。
 * @type {string[]}
 */
let TABLE_WHITELIST = STATIC_TABLES.slice();
try {
  const catalogPath = fileURLToPath(new URL('../schema_catalog.json', import.meta.url));
  const cat = JSON.parse(readFileSync(catalogPath, 'utf8'));
  const catalogTables = (cat.tables || []).map(t => (t.real || '').toLowerCase()).filter(Boolean);
  const merged = new Set([...STATIC_TABLES.map(s => s.toLowerCase()), ...catalogTables]);
  TABLE_WHITELIST = Array.from(merged);
  if (catalogTables.length) {
    console.log(`[sql-validator] 已从 schema_catalog.json 载入 ${catalogTables.length} 张业务表到表白名单`);
  }
} catch (e) {
  console.warn('[sql-validator] 未找到 schema_catalog.json，使用静态表白名单。');
}

/**
 * SQL functions/keywords that are allowed.
 * @type {Set<string>}
 */
const FUNCTION_WHITELIST = new Set([
  // 聚合函数
  'SUM', 'AVG', 'COUNT', 'MIN', 'MAX', 'GROUP_CONCAT', 'DISTINCT',
  'STD', 'STDDEV', 'STDDEV_POP', 'STDDEV_SAMP', 'VARIANCE', 'VAR_POP', 'VAR_SAMP',
  // 数值/数学函数
  'ROUND', 'CEIL', 'CEILING', 'FLOOR', 'TRUNCATE',
  'ABS', 'MOD', 'POWER', 'POW', 'SQRT', 'EXP', 'LN', 'LOG', 'LOG2', 'LOG10',
  'SIGN', 'PI', 'RAND',
  'GREATEST', 'LEAST',
  // 条件/控制流
  'CASE', 'WHEN', 'THEN', 'ELSE', 'END',
  'COALESCE', 'NULLIF', 'IF', 'IFNULL', 'ISNULL', 'ISNOTNULL',
  // 日期/时间函数
  'YEAR', 'MONTH', 'DAY', 'DAYOFMONTH', 'DAYOFWEEK', 'DAYOFYEAR',
  'WEEK', 'WEEKOFYEAR', 'QUARTER', 'HOUR', 'MINUTE', 'SECOND',
  'DATE', 'TIME', 'TIMESTAMP', 'DATETIME', 'YEARWEEK',
  'DATE_FORMAT', 'STR_TO_DATE', 'DATE_ADD', 'DATE_SUB', 'DATEDIFF', 'TIMEDIFF', 'TIMESTAMPDIFF',
  'LAST_DAY', 'MAKEDATE', 'MAKETIME',
  'NOW', 'CURDATE', 'CURTIME', 'CURRENT_DATE', 'CURRENT_TIME', 'CURRENT_TIMESTAMP',
  'UNIX_TIMESTAMP', 'FROM_UNIXTIME', 'EXTRACT',
  // 字符串函数
  'CONCAT', 'CONCAT_WS', 'SUBSTRING', 'SUBSTR', 'MID', 'LEFT', 'RIGHT',
  'LENGTH', 'CHAR_LENGTH', 'CHARACTER_LENGTH', 'OCTET_LENGTH',
  'TRIM', 'LTRIM', 'RTRIM',
  'UPPER', 'LOWER', 'UCASE', 'LCASE',
  'REPLACE', 'INSERT', 'INSTR', 'LOCATE', 'POSITION', 'FIND_IN_SET',
  'LPAD', 'RPAD', 'SPACE', 'REPEAT', 'REVERSE',
  'SUBSTRING_INDEX', 'ELT', 'FIELD', 'ASCII', 'ORD',
  // 注意: CHAR 被编码注入检测拦截，不加入白名单
  'FORMAT', 'REGEXP', 'RLIKE',
  // 类型转换
  'CAST', 'CONVERT',
  // 位/十六进制（只读用途）
  'HEX', 'BIN', 'OCT', 'BIT_LENGTH',
  // JSON 函数（MariaDB 10.2+）
  'JSON_EXTRACT', 'JSON_OBJECT', 'JSON_ARRAY', 'JSON_UNQUOTE', 'JSON_VALID',
  // 窗口函数关键词（不是函数但可能被误判）
  'OVER', 'PARTITION', 'ROWS', 'RANGE', 'UNBOUNDED', 'PRECEDING', 'FOLLOWING', 'CURRENT',
  'ROW_NUMBER', 'RANK', 'DENSE_RANK', 'LAG', 'LEAD', 'NTILE', 'FIRST_VALUE', 'LAST_VALUE', 'CUME_DIST', 'PERCENT_RANK', 'NTH_VALUE',
]);

/**
 * Keywords that must never appear in a SELECT query.
 * @type {string[]}
 */
const BLOCKED_KEYWORDS = [
  'INSERT', 'UPDATE', 'DELETE', 'DROP', 'ALTER', 'CREATE',
  'TRUNCATE', 'GRANT', 'REVOKE', 'MERGE', 'EXEC', 'EXECUTE',
  'ATTACH', 'DETACH', 'PRAGMA', 'VACUUM', 'REINDEX',
  'CALL', 'REPLACE', 'HANDLER', 'CUBE', 'ROLLUP', 'GROUPING',
];

/**
 * Keywords that indicate injection or data-exfiltration attempts.
 * @type {string[]}
 */
const INJECTION_KEYWORDS = [
  'INTO OUTFILE', 'INTO DUMPFILE',
  'LOAD_FILE', 'BENCHMARK', 'SLEEP',
];

/**
 * Maximum allowed LIMIT value.
 * @type {number}
 */
const MAX_LIMIT = 1000;

/**
 * Default LIMIT injected when none is present.
 * @type {number}
 */
const DEFAULT_LIMIT = 100;

/**
 * SQL clause keywords that should never be treated as function calls even when
 * followed by `(` (e.g. `FROM (SELECT ...)`, `WHERE (a OR b)`).
 * @type {Set<string>}
 */
const SQL_KEYWORDS = new Set([
  'SELECT', 'FROM', 'WHERE', 'GROUP', 'ORDER', 'HAVING', 'LIMIT', 'JOIN',
  'LEFT', 'RIGHT', 'INNER', 'OUTER', 'FULL', 'CROSS', 'ON', 'AS', 'AND',
  'OR', 'NOT', 'IN', 'BETWEEN', 'LIKE', 'IS', 'NULL', 'ASC', 'DESC',
  'BY', 'DISTINCT', 'ALL', 'EXISTS', 'ANY', 'SOME', 'WITH', 'RECURSIVE',
  'VALUES', 'INTO', 'USING', 'NATURAL', 'UNION', 'INTERSECT', 'EXCEPT',
]);

// ============================================================
// Tokenizer
// ============================================================

/**
 * Token types produced by the tokenizer.
 * @enum {string}
 */
const TokenType = {
  WORD: 'WORD',       // identifier or keyword
  STRING: 'STRING',   // 'literal' or "literal"
  NUMBER: 'NUMBER',   // 123, 1.5
  PUNCT: 'PUNCT',     // ( ) , ; . * etc.
  OPERATOR: 'OPERATOR', // = < > <= >= <> != + - / %
  COMMENT: 'COMMENT', // -- or /* */
  HEX: 'HEX',         // 0x...
  WHITESPACE: 'WS',
};

/**
 * Tokenize a SQL string into a stream of tokens.
 *
 * @param {string} sql - The SQL string to tokenize.
 * @returns {Array<{type: string, value: string, upper: string, pos: number}>}
 *   Array of token objects. `upper` is the uppercase value for keywords.
 *   Whitespace and comments are preserved but marked accordingly.
 */
export function tokenize(sql) {
  const tokens = [];
  let i = 0;
  const n = sql.length;

  while (i < n) {
    const ch = sql[i];

    // Whitespace
    if (/\s/.test(ch)) {
      let j = i + 1;
      while (j < n && /\s/.test(sql[j])) j++;
      tokens.push({ type: TokenType.WHITESPACE, value: sql.slice(i, j), upper: '', pos: i });
      i = j;
      continue;
    }

    // Line comment -- (but allow Chinese-context comments like '-- 按')
    if (ch === '-' && sql[i + 1] === '-') {
      // consume to end of line
      let j = i + 2;
      while (j < n && sql[j] !== '\n') j++;
      const commentText = sql.slice(i, j);
      tokens.push({ type: TokenType.COMMENT, value: commentText, upper: commentText.toUpperCase(), pos: i });
      i = j;
      continue;
    }

    // Block comment /* */
    if (ch === '/' && sql[i + 1] === '*') {
      let j = i + 2;
      while (j < n && !(sql[j] === '*' && sql[j + 1] === '/')) j++;
      j = Math.min(j + 2, n);
      tokens.push({ type: TokenType.COMMENT, value: sql.slice(i, j), upper: '', pos: i });
      i = j;
      continue;
    }

    // Single-quoted string
    if (ch === "'") {
      let j = i + 1;
      while (j < n) {
        if (sql[j] === "'" && sql[j + 1] === "'") { j += 2; continue; }
        if (sql[j] === "'") { j++; break; }
        j++;
      }
      tokens.push({ type: TokenType.STRING, value: sql.slice(i, j), upper: '', pos: i });
      i = j;
      continue;
    }

    // Double-quoted identifier (SQLite/PostgreSQL)
    if (ch === '"') {
      let j = i + 1;
      while (j < n) {
        if (sql[j] === '"' && sql[j + 1] === '"') { j += 2; continue; }
        if (sql[j] === '"') { j++; break; }
        j++;
      }
      tokens.push({ type: TokenType.STRING, value: sql.slice(i, j), upper: '', pos: i });
      i = j;
      continue;
    }

    // Backtick-quoted identifier (MySQL)
    if (ch === '`') {
      let j = i + 1;
      while (j < n && sql[j] !== '`') j++;
      j = Math.min(j + 1, n);
      tokens.push({ type: TokenType.STRING, value: sql.slice(i, j), upper: '', pos: i });
      i = j;
      continue;
    }

    // Hex literal 0x...
    if (ch === '0' && (sql[i + 1] === 'x' || sql[i + 1] === 'X')) {
      let j = i + 2;
      while (j < n && /[0-9a-fA-F]/.test(sql[j])) j++;
      tokens.push({ type: TokenType.HEX, value: sql.slice(i, j), upper: sql.slice(i, j).toUpperCase(), pos: i });
      i = j;
      continue;
    }

    // Number
    if (/[0-9]/.test(ch) || (ch === '.' && /[0-9]/.test(sql[i + 1]))) {
      let j = i;
      while (j < n && /[0-9.]/.test(sql[j])) j++;
      // exponent
      if (sql[j] === 'e' || sql[j] === 'E') {
        j++;
        if (sql[j] === '+' || sql[j] === '-') j++;
        while (j < n && /[0-9]/.test(sql[j])) j++;
      }
      tokens.push({ type: TokenType.NUMBER, value: sql.slice(i, j), upper: '', pos: i });
      i = j;
      continue;
    }

    // Identifier / keyword
    if (/[A-Za-z_]/.test(ch)) {
      let j = i + 1;
      while (j < n && /[A-Za-z0-9_]/.test(sql[j])) j++;
      const word = sql.slice(i, j);
      tokens.push({ type: TokenType.WORD, value: word, upper: word.toUpperCase(), pos: i });
      i = j;
      continue;
    }

    // Multi-char operators
    const two = sql.slice(i, i + 2);
    if (['<=', '>=', '<>', '!=', '||'].includes(two)) {
      tokens.push({ type: TokenType.OPERATOR, value: two, upper: '', pos: i });
      i += 2;
      continue;
    }

    // Single-char punctuation / operator
    if ('()[],;.'.includes(ch)) {
      tokens.push({ type: TokenType.PUNCT, value: ch, upper: '', pos: i });
      i++;
      continue;
    }
    if ('=<>+-/%*'.includes(ch)) {
      tokens.push({ type: TokenType.OPERATOR, value: ch, upper: '', pos: i });
      i++;
      continue;
    }

    // Unknown char — include as punctuation to avoid infinite loop
    tokens.push({ type: TokenType.PUNCT, value: ch, upper: '', pos: i });
    i++;
  }

  return tokens;
}

/**
 * Filter out whitespace tokens.
 * @param {Array} tokens
 * @returns {Array}
 */
function stripWhitespace(tokens) {
  return tokens.filter(t => t.type !== TokenType.WHITESPACE);
}

// ============================================================
// Simple AST parser
// ============================================================

/**
 * Parse a token stream into a very small AST.
 *
 * This is NOT a full SQL parser. It understands enough to:
 *  - Confirm the statement is a single SELECT
 *  - Extract referenced tables (FROM / JOIN)
 *  - Detect subqueries (parenthesized SELECT)
 *  - Collect all word-tokens used as function calls
 *
 * @param {string} sql - Raw SQL string.
 * @returns {{type: string, tokens: Array, tables: string[], subqueries: Array, functions: string[], raw: string}}
 * @throws {{status: number, message: string}} when the SQL is structurally invalid.
 */
export function parseSimpleAST(sql) {
  const allTokens = tokenize(sql);
  const tokens = stripWhitespace(allTokens);

  if (tokens.length === 0) {
    throw { status: 422, message: '空查询' };
  }

  // First meaningful token must be SELECT
  if (tokens[0].type !== TokenType.WORD || tokens[0].upper !== 'SELECT') {
    throw { status: 422, message: '仅允许 SELECT 查询' };
  }

  // Walk tokens and collect structure
  const tables = [];
  const functions = [];
  const subqueries = [];

  let stmtCount = 1;
  let depth = 0;

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    const next = tokens[i + 1];

    // Detect stacked queries: a semicolon at depth 0 followed by more tokens
    if (tok.type === TokenType.PUNCT && tok.value === ';') {
      // Allow a single trailing semicolon only
      const trailing = tokens.slice(i + 1).filter(t =>
        t.type !== TokenType.WHITESPACE && t.type !== TokenType.COMMENT
      );
      if (trailing.length > 0) {
        stmtCount++;
        // If the next statement starts with SELECT we still reject stacking.
        throw { status: 422, message: '禁止多语句查询' };
      }
    }

    // Track parenthesis depth for subquery detection
    if (tok.type === TokenType.PUNCT && tok.value === '(') {
      depth++;
      // If the next non-ws token is SELECT → subquery
      if (next && next.type === TokenType.WORD && next.upper === 'SELECT') {
        subqueries.push({ startPos: tok.pos });
      }
      continue;
    }
    if (tok.type === TokenType.PUNCT && tok.value === ')') {
      depth = Math.max(0, depth - 1);
      continue;
    }

    // FROM / JOIN → capture table name
    if (tok.type === TokenType.WORD && (tok.upper === 'FROM' || tok.upper === 'JOIN')) {
      const tableTok = tokens[i + 1];
      if (tableTok && tableTok.type === TokenType.WORD) {
        // Skip keywords that can follow FROM (like DISTINCT in rare cases)
        tables.push(tableTok.value);
      } else if (tableTok && tableTok.type === TokenType.PUNCT && tableTok.value === '(') {
        // subquery in FROM — handled by subquery detection
      }
    }

    // Function call: WORD followed by ( — but exclude SQL clause keywords
    // (e.g. FROM (SELECT ...) should not flag FROM as a function)
    if (tok.type === TokenType.WORD && next && next.type === TokenType.PUNCT && next.value === '(') {
      if (!SQL_KEYWORDS.has(tok.upper)) {
        functions.push(tok.upper);
      }
    }
  }

  if (stmtCount > 1) {
    throw { status: 422, message: '禁止多语句查询' };
  }

  return {
    type: 'SELECT',
    tokens,
    tables,
    subqueries,
    functions,
    raw: sql,
  };
}

// ============================================================
// Validators
// ============================================================

/**
 * Check blocked keywords against the token stream (word-boundary aware).
 *
 * @param {Array} tokens - Non-whitespace tokens.
 * @param {string} raw - Raw SQL.
 */
function checkBlockedKeywords(tokens, raw) {
  const upper = raw.toUpperCase();

  for (const kw of BLOCKED_KEYWORDS) {
    // Word-boundary match to avoid catching substrings
    const re = new RegExp(`\\b${kw.replace(/ /g, '\\s+')}\\b`, 'i');
    if (re.test(raw)) {
      throw { status: 422, message: `禁止的 SQL 操作: ${kw}` };
    }
  }

  for (const kw of INJECTION_KEYWORDS) {
    const re = new RegExp(`\\b${kw.replace(/ /g, '\\s+')}\\b`, 'i');
    if (re.test(upper)) {
      throw { status: 422, message: `禁止的注入关键词: ${kw}` };
    }
  }
}

/**
 * Check comments: block comments always blocked; line comments allowed
 * only in safe Chinese contexts (e.g. '-- 按', '-- 趋势').
 *
 * @param {Array} tokens
 */
function checkComments(tokens) {
  for (const tok of tokens) {
    if (tok.type !== TokenType.COMMENT) continue;
    if (tok.value.startsWith('/*')) {
      throw { status: 422, message: '禁止块注释 /* */' };
    }
    if (tok.value.startsWith('--')) {
      // Allow Chinese-context annotations only
      const after = tok.value.slice(2).trim();
      // Must start with a CJK character to be considered safe
      if (!/[\u4e00-\u9fff]/.test(after.charAt(0))) {
        throw { status: 422, message: '禁止行注释 --（可能用于注入）' };
      }
    }
  }
}

/**
 * Check hex encoding (0x with 4+ hex chars) and char() function injection.
 *
 * @param {Array} tokens
 */
function checkEncodingInjection(tokens) {
  for (const tok of tokens) {
    if (tok.type === TokenType.HEX && tok.value.length >= 6) {
      // 0x + 4 hex digits = length 6
      throw { status: 422, message: '禁止十六进制编码注入' };
    }
    if (tok.type === TokenType.WORD && tok.upper === 'CHAR' && /^char$/i.test(tok.value)) {
      // char() function — check it's followed by (
      throw { status: 422, message: '禁止 char() 编码注入' };
    }
  }
}

/**
 * Verify all referenced tables are in the whitelist.
 *
 * @param {string[]} tables
 */
function checkTableWhitelist(tables) {
  for (const t of tables) {
    const lower = t.toLowerCase();
    if (!TABLE_WHITELIST.includes(lower)) {
      throw { status: 422, message: `不允许查询表: ${t}` };
    }
  }
}

/**
 * Verify all function calls are in the whitelist.
 *
 * @param {string[]} functions
 */
function checkFunctionWhitelist(functions) {
  for (const fn of functions) {
    if (!FUNCTION_WHITELIST.has(fn)) {
      throw { status: 422, message: `不允许的函数: ${fn}` };
    }
  }
}

/**
 * Inject or cap a LIMIT clause.
 * - If no LIMIT present, append `LIMIT <DEFAULT_LIMIT>`.
 * - If LIMIT present, cap the value at MAX_LIMIT.
 *
 * @param {string} sql
 * @returns {string}
 */
function injectLimit(sql) {
  // Check for existing LIMIT (case-insensitive, word-boundary)
  const limitRe = /\bLIMIT\s+(\d+)\b/i;
  const match = sql.match(limitRe);

  if (match) {
    const original = parseInt(match[1], 10);
    const capped = Math.min(original, MAX_LIMIT);
    return sql.replace(limitRe, `LIMIT ${capped}`);
  }

  // Strip trailing semicolons/whitespace, then append LIMIT
  const trimmed = sql.replace(/[\s;]+$/, '');
  return `${trimmed} LIMIT ${DEFAULT_LIMIT}`;
}

/**
 * Recursively validate subqueries. Because our tokenizer flattens the whole
 * string, the top-level checks already cover subquery keywords. This function
 * re-parses each subquery span to ensure structural safety.
 *
 * @param {string} sql
 */
function checkSubqueries(sql) {
  // Find every parenthesized SELECT and validate it independently.
  const upper = sql.toUpperCase();
  let idx = 0;
  while ((idx = upper.indexOf('SELECT', idx)) !== -1) {
    // walk backwards to find an opening paren that starts this subquery
    let depth = 0;
    let openParen = -1;
    for (let j = idx - 1; j >= 0; j--) {
      const c = sql[j];
      if (c === ')') depth++;
      else if (c === '(') {
        if (depth === 0) { openParen = j; break; }
        depth--;
      }
    }
    if (openParen === -1) { idx += 6; continue; }

    // Find matching close paren
    depth = 1;
    let closeParen = -1;
    for (let j = openParen + 1; j < sql.length; j++) {
      if (sql[j] === '(') depth++;
      else if (sql[j] === ')') {
        depth--;
        if (depth === 0) { closeParen = j; break; }
      }
    }
    if (closeParen === -1) break;

    const subSql = sql.slice(openParen + 1, closeParen);
    // Recursively validate the subquery (without re-injecting LIMIT)
    try {
      const subAst = parseSimpleAST(subSql);
      checkTableWhitelist(subAst.tables);
      checkFunctionWhitelist(subAst.functions);
    } catch (e) {
      // Re-throw with context
      throw e.status ? e : { status: 422, message: '子查询结构无效' };
    }

    idx = closeParen + 1;
  }
}

// ============================================================
// Main entry point
// ============================================================

/**
 * Validate a SQL string for safe execution.
 *
 * @param {string} sql - The SQL to validate.
 * @returns {{valid: true, sql: string}} Result with sanitized SQL.
 * @throws {{status: number, message: string}} When validation fails.
 */
export function validateSql(sql) {
  if (typeof sql !== 'string' || sql.length === 0) {
    throw { status: 422, message: '空查询' };
  }

  const trimmed = sql.trim();

  // 1. Tokenize + parse into AST (also rejects non-SELECT / multi-statement)
  const ast = parseSimpleAST(trimmed);

  // 2. Check comments (block comments always blocked; line comments only in CJK context)
  checkComments(ast.tokens);

  // 3. Check blocked keywords & injection keywords
  checkBlockedKeywords(ast.tokens, trimmed);

  // 4. Check hex/char encoding injection
  checkEncodingInjection(ast.tokens);

  // 5. Table whitelist
  checkTableWhitelist(ast.tables);

  // 6. Function whitelist
  checkFunctionWhitelist(ast.functions);

  // 7. Recursively validate subqueries
  checkSubqueries(trimmed);

  // 8. Inject / cap LIMIT
  const sanitized = injectLimit(trimmed);

  return { valid: true, sql: sanitized };
}

export default { validateSql, tokenize, parseSimpleAST };
