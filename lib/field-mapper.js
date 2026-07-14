/**
 * Field Mapper — Bidirectional column-name desensitization
 *
 * The LLM never sees real column names. Instead of `revenue` it sees
 * `field_020`. This module rewrites SQL in both directions:
 *   - desensitize(sql): real names → field_XXX codes (for the LLM prompt)
 *   - restore(sql):     field_XXX codes → real names (for DB execution)
 *
 * @module lib/field-mapper
 */

// ============================================================
// Schema definition — real column names grouped by table
// ============================================================

/**
 * @typedef {Object} ColumnDef
 * @property {string} name      Real column name.
 * @property {string} code      Desensitized code (field_XXX).
 * @property {string} type      SQL type (TEXT, REAL, INTEGER, ...).
 * @property {string} [desc]    Human-readable description (Chinese).
 */

/**
 * @typedef {Object} TableDef
 * @property {string} name      Real table name.
 * @property {string} code      Desensitized table code (not used for rewrite,
 *                              kept for metadata).
 * @property {ColumnDef[]} columns
 */

/**
 * Full schema with real names. This is the single source of truth — all
 * desensitized codes are derived from it.
 *
 * @type {TableDef[]}
 */
const SCHEMA = [
  {
    name: 'management_reports',
    code: 'table_001',
    columns: [
      { name: 'department',  code: 'field_001', type: 'TEXT',  desc: '部门/事业部名称' },
      { name: 'year',        code: 'field_002', type: 'INTEGER', desc: '财年' },
      { name: 'month',       code: 'field_003', type: 'INTEGER', desc: '月份 (1-12)' },
      { name: 'category',    code: 'field_004', type: 'TEXT',  desc: '一级科目' },
      { name: 'subcategory', code: 'field_005', type: 'TEXT',  desc: '二级科目' },
      { name: 'client',      code: 'field_006', type: 'TEXT',  desc: '客户/子部门名称' },
      { name: 'value',       code: 'field_007', type: 'REAL',  desc: '金额或比率' },
      { name: 'unit',        code: 'field_008', type: 'TEXT',  desc: '单位' },
    ],
  },
  {
    name: 'companies',
    code: 'table_010',
    columns: [
      { name: 'name',      code: 'field_010', type: 'TEXT', desc: '公司名称' },
      { name: 'region',    code: 'field_011', type: 'TEXT', desc: '区域' },
    ],
  },
  {
    name: 'income_statements',
    code: 'table_020',
    columns: [
      { name: 'revenue',           code: 'field_020', type: 'REAL', desc: '营业收入(元)' },
      { name: 'cost',              code: 'field_021', type: 'REAL', desc: '营业成本(元)' },
      { name: 'gross_profit',      code: 'field_022', type: 'REAL', desc: '毛利润(元)' },
      { name: 'operating_expense', code: 'field_023', type: 'REAL', desc: '营业费用(元)' },
      { name: 'net_profit',        code: 'field_024', type: 'REAL', desc: '净利润(元)' },
    ],
  },
  {
    name: 'balance_sheets',
    code: 'table_030',
    columns: [
      { name: 'total_assets',         code: 'field_030', type: 'REAL', desc: '总资产(元)' },
      { name: 'current_assets',       code: 'field_031', type: 'REAL', desc: '流动资产(元)' },
      { name: 'total_liabilities',    code: 'field_032', type: 'REAL', desc: '总负债(元)' },
      { name: 'current_liabilities',  code: 'field_033', type: 'REAL', desc: '流动负债(元)' },
      { name: 'equity',               code: 'field_034', type: 'REAL', desc: '所有者权益(元)' },
    ],
  },
  {
    name: 'cash_flows',
    code: 'table_040',
    columns: [
      { name: 'operating_cf',  code: 'field_040', type: 'REAL', desc: '经营活动现金流(元)' },
      { name: 'investing_cf',  code: 'field_041', type: 'REAL', desc: '投资活动现金流(元)' },
      { name: 'financing_cf',  code: 'field_042', type: 'REAL', desc: '筹资活动现金流(元)' },
      { name: 'net_cash_flow', code: 'field_043', type: 'REAL', desc: '净现金流(元)' },
    ],
  },
  {
    name: 'audit_logs',
    code: 'table_050',
    columns: [
      { name: 'user_id',  code: 'field_050', type: 'TEXT', desc: '用户标识' },
      { name: 'question', code: 'field_051', type: 'TEXT', desc: '用户问题' },
      { name: 'status',   code: 'field_052', type: 'TEXT', desc: '状态' },
    ],
  },
];

/**
 * Fields that are safe to show to the LLM without desensitization because
 * they carry no business-sensitive meaning (only time/period context).
 *
 * @type {Set<string>}
 */
const WHITELIST = new Set(['year', 'month', 'period', 'unit']);

// ============================================================
// Build lookup maps (once)
// ============================================================

/** Real column name → code. */
const realToCode = new Map();
/** Code → real column name. */
const codeToReal = new Map();
/** Real table names. */
const tableNames = new Set();

for (const table of SCHEMA) {
  tableNames.add(table.name);
  for (const col of table.columns) {
    if (WHITELIST.has(col.name)) continue; // keep whitelisted fields as-is
    realToCode.set(col.name, col.code);
    codeToReal.set(col.code, col.name);
  }
}

/**
 * Build a case-insensitive regex that matches any of the given keys as whole
 * words (identifiers). Used for safe string replacement.
 *
 * @param {string[]} keys
 * @returns {RegExp}
 */
function buildWordBoundaryRegex(keys) {
  // Sort by length desc so longer names win (e.g. current_liabilities before current)
  const sorted = [...keys].sort((a, b) => b.length - a.length);
  const escaped = sorted.map(k => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  // \b doesn't work well with underscores, so use lookarounds
  return new RegExp(`(?<![A-Za-z0-9_])(${escaped.join('|')})(?![A-Za-z0-9_])`, 'g');
}

const realToCodeRe = buildWordBoundaryRegex([...realToCode.keys()]);
const codeToRealRe = buildWordBoundaryRegex([...codeToReal.keys()]);

// ============================================================
// Public API
// ============================================================

/**
 * Replace real column names in a SQL string with desensitized field_XXX codes.
 * Whitelisted fields (year, month, period, unit) are left untouched.
 *
 * @param {string} sql - SQL containing real column names.
 * @returns {string} SQL with field_XXX codes substituted in.
 */
export function desensitize(sql) {
  if (typeof sql !== 'string') return sql;
  return sql.replace(realToCodeRe, (match) => {
    const code = realToCode.get(match);
    return code || match;
  });
}

/**
 * Replace desensitized field_XXX codes in a SQL string with real column names.
 * This is the inverse of {@link desensitize} and is used right before executing
 * the SQL on the database.
 *
 * @param {string} sql - SQL containing field_XXX codes.
 * @returns {string} SQL with real column names restored.
 */
export function restore(sql) {
  if (typeof sql !== 'string') return sql;
  return sql.replace(codeToRealRe, (match) => {
    const real = codeToReal.get(match);
    return real || match;
  });
}

/**
 * Return the real schema (with real table & column names) for internal use.
 *
 * @returns {TableDef[]} Deep copy of the schema.
 */
export function getSchemaMetadata() {
  return JSON.parse(JSON.stringify(SCHEMA));
}

/**
 * Return a desensitized schema (field_XXX codes) suitable for inclusion in an
 * LLM prompt. Table names are kept real so the LLM can reference them; only
 * column names are desensitized.
 *
 * @returns {TableDef[]} Schema copy with desensitized column names/codes.
 */
export function getDesensitizedSchema() {
  return SCHEMA.map(table => ({
    name: table.name,
    code: table.code,
    columns: table.columns.map(col => ({
      name: WHITELIST.has(col.name) ? col.name : col.code,
      code: col.code,
      type: col.type,
      desc: WHITELIST.has(col.name) ? col.desc : `字段${col.code}`,
    })),
  }));
}

export default { desensitize, restore, getSchemaMetadata, getDesensitizedSchema };
