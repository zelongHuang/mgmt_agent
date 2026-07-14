import 'dotenv/config';
import express from 'express';
import multer from 'multer';
import XLSX from 'xlsx';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { createAdapter } from './db/adapter.js';
import { runMigrations } from './db/migrate.js';
import { seedExtendedData } from './db/seed-extended.js';
import { seedFinancialStatements } from './db/seed-financials.js';
import { validateSql as astValidateSql } from './lib/sql-validator.js';
import { restoreSql, desensitizeRows, restoreAnalysisTokens, buildMysqlSystemPrompt as generateMysqlPrompt, getCatalog, refreshCatalog, selectRelevantTables } from './lib/semantic-layer.js';
import { detectDeterministicIntent, computeDeterministicAnalysis, detectMatrixIntent, computeMatrix as computeAnalysisMatrix, parsePeriod } from './lib/matrix-engine.js';
import { createAuditLogger } from './lib/audit-logger.js';
import { createAuthManager } from './lib/auth.js';
import { createLLMAnalyzer } from './lib/llm-analyzer.js';
import { createConversationManager } from './lib/conversation.js';
import { parseVizIntent, buildVizInstruction } from './lib/viz.js';
import { createRatioEngine } from './lib/finance-ratios.js';
import { detectAnomalies } from './lib/anomaly-detector.js';
import { buildQueryPlan, looksLikeExplicitQuery, shouldClarifyWithPlan, buildClarificationFromPlan, isPureTransformRequest as isPureTransformRequestByPlan } from './lib/query-planner.js';
import { validateQueryResultAgainstPlan } from './lib/query-validator.js';
import { buildChartPlan } from './lib/chart-plan.js';
import { summarizeQueryPlan } from './lib/query-plan-schema.js';
import { orchestrateQuestion, runFinancialAnalysisAgent } from './lib/agent-orchestrator.js';
import { resolveDepartments as resolveSemanticDepartments, resolveMetrics as resolveSemanticMetrics, getUnsupportedIndicators as getUnsupportedIndicatorsFromKb, retrieveKnowledge } from './lib/financial-knowledge-base.js';
import { executeQueryWithRepair } from './lib/query-repair.js';
import { DEFAULT_TIMEOUT_LIMITS, StageError, createStageLogger, retryStage, runStageWithTimeout, shouldClarifyFromPlan, isTechnicalStageError } from './lib/request-runtime.js';
import { transformLongMetricRows } from './lib/result-transform.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const app = express();
app.use(express.json({ limit: '50mb' }));

// CORS support
import cors from 'cors';
app.use(cors({ origin: process.env.CORS_ORIGIN || '*' }));

// File upload
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 50 * 1024 * 1024 } });

const DB_TYPE = (process.env.DB_TYPE || 'sqlite').toLowerCase();
const db = await createAdapter();
console.log(`数据库驱动: ${db.type}`);

// 目录驱动：从 schema_catalog.json 载入全部业务真实表名，供 SQL 校验白名单使用（支持多表 JOIN）
let ALLOWED_TABLES = [
  'management_reports', 'companies', 'income_statements', 'balance_sheets', 'cash_flows',
  'audit_logs', 'account_balances', 'budget_executions', 'users', 'conversations', 'conversation_messages',
  'mgmt_dwd_management_report_monthly', 'mgmt_bi_management_monthly_summary',
  'mgmt_bi_department_kpi_monthly', 'mgmt_bi_financial_overview',
  'mgmt_dwd_financial_statement', 'mgmt_dwd_collection_monthly',
  'mgmt_dwd_channel_business_annual', 'mgmt_dwd_channel_business_monthly',
  'mgmt_dwd_headcount_data', 'mgmt_dwd_accounts_receivable_detail',
  'mgmt_bi_yoy_mom_analysis', 'mgmt_bi_quarterly_analysis',
  'mgmt_bi_subject_summary_clean', 'mgmt_bi_headcount_data',
  'mgmt_record_2025_ic_detail', 'mgmt_dim_date', 'mgmt_dim_subject_mapping',
  'ar_receivable_snapshot', 'ar_collection_target',
];
try {
  const cat = JSON.parse(readFileSync(fileURLToPath(new URL('./schema_catalog.json', import.meta.url)), 'utf8'));
  const set = new Set(ALLOWED_TABLES.map(s => s.toLowerCase()));
  for (const t of (cat.tables || [])) if (t.real) set.add(t.real.toLowerCase());
  ALLOWED_TABLES = Array.from(set);
  console.log(`[server] 已载入 ${ALLOWED_TABLES.length} 张表到 SQL 校验白名单（多表JOIN可用）`);
} catch (e) {
  console.warn('[server] schema_catalog.json 未找到，使用静态表白名单');
}

// Initialize modules
const auditLogger = await createAuditLogger(db);
const authManager = await createAuthManager(db);
const llmAnalyzer = createLLMAnalyzer({
  apiKey: process.env.LLM_API_KEY || '',
  model: process.env.LLM_MODEL || 'deepseek-chat',
  endpoint: process.env.LLM_ENDPOINT || 'https://api.deepseek.com/v1/chat/completions',
});
const conversationManager = createConversationManager(db);
const ratioEngine = createRatioEngine(db);

// Auth middleware (optional - defaults to demo user if not authenticated)
function authMiddleware(req, _res, next) {
  const token = req.headers.authorization?.replace('Bearer ', '');
  if (token) {
    const session = authManager.isSessionValid(token);
    if (session) {
      req.user = session;
      req.authToken = token;
    }
  }
  // Default to demo user if no auth
  if (!req.user) {
    req.user = { userId: 'demo', role: 'admin', departments: [] };
  }
  next();
}

// Schema
if (db.type === 'sqlite') {
  db.exec(`
    CREATE TABLE IF NOT EXISTS management_reports (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      department  TEXT NOT NULL,
      year        INTEGER NOT NULL,
      month       INTEGER NOT NULL,
      category    TEXT NOT NULL,
      subcategory TEXT DEFAULT '',
      client      TEXT DEFAULT '',
      value       REAL NOT NULL DEFAULT 0,
      unit        TEXT DEFAULT '元'
    );
    CREATE INDEX IF NOT EXISTS idx_mr_dept_year ON management_reports(department, year);
    CREATE INDEX IF NOT EXISTS idx_mr_category ON management_reports(category);
    CREATE INDEX IF NOT EXISTS idx_mr_month ON management_reports(year, month);

    CREATE TABLE IF NOT EXISTS companies (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT, department TEXT, region TEXT);
    CREATE TABLE IF NOT EXISTS income_statements (id INTEGER PRIMARY KEY AUTOINCREMENT, company_id INTEGER, report_date TEXT, period TEXT, year INTEGER, revenue REAL, cost REAL, gross_profit REAL, operating_expense REAL, net_profit REAL);
    CREATE TABLE IF NOT EXISTS balance_sheets (id INTEGER PRIMARY KEY AUTOINCREMENT, company_id INTEGER, report_date TEXT, period TEXT, year INTEGER, total_assets REAL, current_assets REAL, total_liabilities REAL, current_liabilities REAL, equity REAL);
    CREATE TABLE IF NOT EXISTS cash_flows (id INTEGER PRIMARY KEY AUTOINCREMENT, company_id INTEGER, report_date TEXT, period TEXT, year INTEGER, operating_cf REAL, investing_cf REAL, financing_cf REAL, net_cash_flow REAL);
    CREATE TABLE IF NOT EXISTS audit_logs (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT, question TEXT, generated_sql TEXT, executed_sql TEXT, row_count INTEGER, execution_time_ms REAL, status TEXT, error_message TEXT, ip TEXT, created_at TEXT DEFAULT (datetime('now')));
  `);
  // 检查是否需要提示导入
  const mrCount = db.prepare('SELECT COUNT(*) AS c FROM management_reports').get()?.c || 0;
  if (mrCount === 0) {
    console.log('管理报表数据为空，上传 Excel 文件开始分析。');
  } else {
    console.log(`管理报表: ${mrCount} 条记录`);
  }
}

// Run migrations (SQLite only — MySQL tables already exist)
if (db.type === 'sqlite') {
  await runMigrations(db);
}

// Only seed demo data if explicitly enabled in .env
// This ensures production deployments start with a clean slate.
// User data comes from Excel import, not from hardcoded seeds.
const isMysql = (process.env.DB_TYPE || 'sqlite').toLowerCase().includes('mysql') || (process.env.DB_TYPE || '').toLowerCase() === 'mariadb';

if (isMysql) {
  console.log('MariaDB 模式 — 直接连接远程数据库，跳过本地 seed');
  try {
    const tables = await db.getTableCounts();
    const mr = tables.find(t => t.table === 'mgmt_dwd_management_report_monthly');
    if (mr) console.log(`  管理报表: ${mr.count} 条记录`);
    const kpi = tables.find(t => t.table === 'mgmt_bi_department_kpi_monthly');
    if (kpi) console.log(`  部门KPI: ${kpi.count} 条记录`);
  } catch(e) { console.log('  表统计获取失败:', e.message); }
} else if (process.env.SEED_DEMO === '1' || process.env.SEED_DEMO === 'true') {
  console.log('SEED_DEMO=1 -> loading demo financial data...');
  seedExtendedData(db);
  seedFinancialStatements(db);
} else {
  console.log('Demo seed disabled (set SEED_DEMO=1 in .env to enable demo data)');
  console.log('Import your Excel data via the web interface to get started.');
  // Still seed default users for RBAC
  const userCount = db.prepare('SELECT COUNT(*) AS c FROM users').get()?.c || 0;
  if (userCount === 0) {
    db.prepare(`INSERT INTO users (username, password_hash, salt, role, departments) VALUES (?,?,?,?,?)`).run('admin', 'demo_hashed_not_real', 'salt', 'admin', '[]');
    db.prepare(`INSERT INTO users (username, password_hash, salt, role, departments) VALUES (?,?,?,?,?)`).run('analyst', 'demo_hashed_not_real', 'salt', 'analyst', '[]');
    console.log('  Seeded 2 default users (admin/analyst)');
  }
}

// ============================================================
// DeepSeek LLM 客户端
// ============================================================
const LLM_API_KEY = process.env.LLM_API_KEY || '';
const LLM_MODEL = process.env.LLM_MODEL || 'deepseek-chat';
const LLM_ENDPOINT = process.env.LLM_ENDPOINT || 'https://api.deepseek.com/v1/chat/completions';
const LLM_PROVIDER = (process.env.LLM_PROVIDER || 'deepseek').toLowerCase();
const LLM_ENABLED = LLM_API_KEY && LLM_API_KEY !== 'your_deepseek_api_key_here';
const LLM_SQL_TIMEOUT_MS = Number(process.env.LLM_SQL_TIMEOUT_MS || DEFAULT_TIMEOUT_LIMITS.llm_sql_generation || 45000);
const LLM_JSON_TIMEOUT_MS = Number(process.env.LLM_JSON_TIMEOUT_MS || DEFAULT_TIMEOUT_LIMITS.knowledge_retrieval || 25000);
const LLM_ENABLE_THINKING = /^(1|true|yes)$/i.test(process.env.LLM_ENABLE_THINKING || '');
const LLM_SQL_MAX_TOKENS = Number(process.env.LLM_SQL_MAX_TOKENS || 4096);

if (LLM_ENABLED) {
  console.log(`LLM: ${LLM_PROVIDER} (${LLM_MODEL}) 已配置`);
}

function safeJson(data) {
  try { return JSON.stringify(data); } catch { return '[unserializable]'; }
}

function getRelevantSchemaSummary(question, maxColumns = 8) {
  return selectRelevantTables(question).map((table) => ({
    code: table.code,
    table: table.real,
    role: table.role,
    columns: Array.isArray(table.columns)
      ? table.columns.slice(0, maxColumns).map((col) => `${col.name}:${col.type}`)
      : [],
  }));
}

function buildCompactSqlPrompt({ question, analysisContext, queryPlan, repairHistory = [], mode = 'retry' } = {}) {
  const knowledge = retrieveKnowledge(question, queryPlan);
  return [
    `[mode] ${mode}`,
    `[question] ${question}`,
    `[department] ${analysisContext?.department || analysisContext?.departments?.[0] || ''}`,
    `[periods] ${safeJson(analysisContext?.periods || [])}`,
    `[metrics] ${safeJson(analysisContext?.metrics || [])}`,
    `[comparison] ${safeJson(analysisContext?.comparison || null)}`,
    `[output_plan] ${safeJson(analysisContext?.outputPlan || null)}`,
    `[schema_summary] ${safeJson(getRelevantSchemaSummary(question))}`,
    `[metric_knowledge] ${safeJson((knowledge?.metrics || []).map((metric) => ({
      metric_code: metric.metric_code,
      metric_name: metric.metric_name,
      type: metric.type,
      formula: metric.formula,
      source_table: metric.source_table,
      source_field: metric.source_field,
      source_subjects: metric.source_subjects || [],
    })))}`,
    repairHistory.length ? `[repair_history] ${safeJson(repairHistory)}` : '',
    'Return one SELECT statement only.',
    'Prefer long-table output: department, year, month, metric_code, metric_value.',
    'Do not include conversation history, chart prompt, summary prompt, or unrelated tables.',
  ].filter(Boolean).join('\\n');
}

function buildTechnicalErrorPayload({ requestId, stageError, analysisContext, sql = '', retries = [] } = {}) {
  return {
    success: false,
    type: 'technical_error',
    request_id: requestId,
    error_code: stageError?.code || 'TECHNICAL_ERROR',
    current_stage: stageError?.stage || 'unknown',
    message: '本次查询遇到了技术执行问题，系统已自动重试但仍未成功。',
    analysis_context: analysisContext ? {
      department: analysisContext.department || analysisContext.departments?.[0] || null,
      metrics: analysisContext.metrics || [],
      current_period: analysisContext.current_period || analysisContext.period || null,
      comparison_period: analysisContext.comparison_period || null,
      layout: analysisContext.layout || analysisContext.outputFormat || null,
      columns: analysisContext.outputPlan?.columns || null,
      query_spec: analysisContext.querySpec || null,
    } : null,
    sql,
    retry_history: retries,
    error_message: stageError?.message || '',
  };
}

/**
 * 构建系统提示词（含数据库结构 + 完整科目体系 + 业务规则）
 */
async function buildSystemPrompt(question) {
  const dbType = (process.env.DB_TYPE || 'sqlite').toLowerCase();

  if (dbType === 'mysql' || dbType === 'mariadb') {
    return generateMysqlPrompt(question);
  }
  return buildSqliteSystemPrompt();
}

function buildMysqlSystemPrompt() {
  return `你是一位资深财务分析师，服务于公司法务事业部及关联业务线的管理报表分析。

【数据库: MariaDB mgmt_finance — 以下是核心表】

【表1: mgmt_dwd_management_report_monthly（管理报表明细 — 核心查询表）】
每条记录代表一个部门在某个月某个科目的数值。
字段说明:
  dept_name_norm      VARCHAR   — 部门/事业部技术名称（如"保险事业部"、"诉责险业务部"）
  dept_analysis       VARCHAR   — 【重要】分析部门/业务品牌名称（如"法羽"、"烁法"、"金融事业部"）
                         ⚠️ 用户口中的部门名通常指 dept_analysis 而非 dept_name_norm！
                         映射关系：法羽=保险事业部+诉责险业务部，烁法=增值业务部，跃迁=金融事业二部+跃迁
                         当用户提到"法羽"时必须用 dept_analysis='法羽' 或 dept_name_norm IN ('保险事业部','诉责险业务部')
  report_month        DATE      — 报告月末日期（如"2025-12-31"，月份判断用 MONTH(report_month) 或 YEAR(report_month)）
  source_year         INT       — 数据来源年份
  level1_subject      VARCHAR   — 一级科目（如"（一）含税收入"）
  level2_subject      VARCHAR   — 二级科目（如"人力成本"）
  customer_name_norm  VARCHAR   — 客户名称（可能为空）
  metric_kind         VARCHAR   — 指标类型（"amount"或"ratio"）
  amount              DECIMAL   — 金额（元）或比率数值
  amount_year_total   DECIMAL   — 年度累计金额
  is_summary_row      TINYINT   — 是否汇总行（1=汇总,0=明细）

【表2: mgmt_bi_department_kpi_monthly（部门KPI月度汇总）】
部门级的收入/成本/利润/利润率指标，适合快速查看部门经营状况。
字段说明:
  dept_name_norm      VARCHAR   — 部门名称
  report_month        DATE      — 报告月末日期
  revenue             DECIMAL   — 收入
  cost                DECIMAL   — 成本
  expense             DECIMAL   — 费用
  collection_amount   DECIMAL   — 回款金额
  gross_profit        DECIMAL   — 毛利润
  net_profit          DECIMAL   — 净利润
  gross_margin        DECIMAL   — 毛利率（小数，如0.1052=10.52%）
  net_margin          DECIMAL   — 净利润率（小数）

【表3: mgmt_dwd_financial_statement（三大财务报表明细）】
字段说明:
  company_short_name  VARCHAR   — 公司简称
  report_date         DATE      — 报告日期
  statement_type      VARCHAR   — 报表类型（如"利润表"、"资产负债表"）
  account_item        VARCHAR   — 科目名称
  amount              DECIMAL   — 金额

【表4: mgmt_record_2025_ic_detail（2025年内部往来明细）】
字段说明:
  customer_name       VARCHAR   — 客户名称
  department          VARCHAR   — 部门
  sales_person        VARCHAR   — 销售人员
  estimated_revenue   DECIMAL   — 预计收入
  invoice_amount      DECIMAL   — 开票金额
  payment_amount      DECIMAL   — 回款金额
  estimated_lawyer_fee DECIMAL  — 预计律师费
  actual_lawyer_fee   DECIMAL   — 实际律师费

【可用部门】（17个）
金融事业二部、金融事业部、阿里事业部、京东事业部、头条事业部、电商事业部、出行事业部、保险事业部、本地生活事业部、大湾战区、解决方案部、知识产权事业部、内容平台事业部、增值业务部、诉责险业务部、烨律通、跃迁

【指标映射表 — 关键：哪些指标可直接查询，哪些需要计算，哪些数据库不支持】
✅ 可直接查询的指标（用mgmtdwd或mgmtbi_kpi表）：
  - 销售额/含税收入/主营业务收入 → mgmt_dwd.level1_subject LIKE '%含税收入%' 或 mgmt_bi_kpi.revenue
  - 律师成本/主营业务成本 → mgmt_dwd.level1_subject LIKE '%律师成本%' 或 mgmt_bi_kpi.cost
  - 毛利率 → mgmt_dwd.level1_subject LIKE '%毛利率%' 或 mgmt_bi_kpi.gross_margin
  - 净利润率/业务利润率 → mgmt_dwd.level1_subject LIKE '%业务利润率%' 或 mgmt_bi_kpi.net_margin
  - 运营成本 → mgmt_dwd.level1_subject LIKE '%运营成本%'
  - 人力成本 → mgmt_dwd.level2_subject LIKE '%人力成本%'
  - 回款金额 → mgmt_bi_kpi.collection_amount
  - 毛利润 → mgmt_bi_kpi.gross_profit
  - 净利润 → mgmt_bi_kpi.net_profit

❌ 数据库不支持的指标（如果用户要求，请生成可查询的指标，并在结果中说明以下指标无数据）：
  - 资产周转率（需要"应收账款期末余额"字段，数据库中不存在）
  - 占用资金（需要"应收账款、应付账款、应付职工薪酬"字段，数据库中不存在）
  - 前五大客户收入占比（需要按客户聚合排序的子查询，数据库中customer_name_norm是客户名称，不是投资企业）
  - 总资产、净资产、资产负债率（资产负债表字段未接入当前表）

⚠️ 自定义映射（dept_analysis 分析部门字段）：
  - "法羽" = dept_analysis='法羽' （覆盖保险事业部+诉责险业务部，SQL用 WHERE dept_analysis='法羽' 或 IN）
  - "烁法" = dept_analysis='烁法' （对应增值业务部）
  - "跃迁" = dept_analysis='跃迁' （覆盖金融事业二部+跃迁）
  - 用户提到的其他"投资企业"如宝单侠、品维、亿中达、星法云、律创数科、百信诚、贵州律通、公法等，这些可能是客户名称，不是部门名称。如果用户要求按这些维度查询，应使用 customer_name_norm 字段作为行维度，但要注意这些客户名称可能不在数据库中。

【SQL 生成规则 — 必须严格遵守】
1. 只生成 SELECT 语句，绝对禁止 INSERT/UPDATE/DELETE/DROP/ALTER/CREATE/TRUNCATE
2. 必须包含 LIMIT，单次最多 500 行
3. 不要在 SQL 中使用 -- 或 /* */ 注释
4. 所有列别名必须使用中文，列别名中不要加单位后缀（如不要写"1月(十萬)"，直接写"1月"）
5. 时间筛选用 YEAR(report_month) 和 MONTH(report_month)
6. 科目筛选用 level1_subject LIKE '%含税收入%'，部门筛选优先用 dept_analysis（分析部门），也可用 dept_name_norm
   例如：用户说"法羽的数据" → WHERE dept_analysis='法羽' 或 dept_name_norm IN ('保险事业部','诉责险业务部')
7. 聚合规则: 收入/成本类 → SUM(amount)；利润率/毛利率 → AVG(amount)
8. 除零保护: 涉及除法用 CASE WHEN 或 NULLIF
9. 只输出 SQL 语句，用 \`\`\`sql 包裹，不要任何额外解释

【交叉表/行转列规则 — 极其重要】
当用户要求"客户为行、科目为列"或"竖列是客户、横行是科目"等交叉表时:
- MariaDB 不支持 PIVOT 语法！绝对不能用 PIVOT、UNPIVOT、CROSSTAB 等关键词
- 必须用 CASE WHEN + SUM/AVG 聚合实现行转列
- 例如：SELECT customer_name_norm AS 客户名称, SUM(CASE WHEN level1_subject LIKE '%含税收入%' THEN amount ELSE 0 END) AS 含税收入, SUM(CASE WHEN level1_subject LIKE '%律师成本%' THEN amount ELSE 0 END) AS 律师成本 FROM mgmt_dwd_management_report_monthly WHERE ... GROUP BY customer_name_norm
- 毛利率作为比率列，用 AVG(CASE WHEN level1_subject LIKE '%毛利率%' THEN amount END) AS 毛利率
- 多部门汇总时，dept_name_norm IN ('保险事业部','诉责险业务部') 且不要 JOIN 其他表
- 时间范围：2026年1-3月 = YEAR(report_month)=2026 AND MONTH(report_month) BETWEEN 1 AND 3
- "法羽" = 保险事业部 + 诉责险事业部，查询时两个部门都要包含

【常见查询示例 — 直接可执行】
- 各事业部收入排名:
\`\`\`sql
SELECT dept_name_norm AS 部门, SUM(amount) AS 收入
FROM mgmt_dwd_management_report_monthly
WHERE level1_subject LIKE '%含税收入%' AND YEAR(report_month)=2025 AND metric_kind='amount'
GROUP BY dept_name_norm ORDER BY 收入 DESC LIMIT 20\`\`\`
- 部门KPI对比（直接用BI层汇总表）:
\`\`\`sql
SELECT dept_name_norm AS 部门, SUM(revenue) AS 收入, SUM(cost) AS 成本, SUM(gross_profit) AS 毛利, ROUND(AVG(gross_margin)*100,2) AS 毛利率百分比
FROM mgmt_bi_department_kpi_monthly WHERE YEAR(report_month)=2025
GROUP BY dept_name_norm ORDER BY 收入 DESC LIMIT 20\`\`\`
- 某部门月度收入趋势（关键：按月分组，返回12行）:
\`\`\`sql
SELECT MONTH(report_month) AS 月份, SUM(amount) AS 含税收入
FROM mgmt_dwd_management_report_monthly
WHERE dept_name_norm='金融事业部' AND level1_subject LIKE '%含税收入%' AND YEAR(report_month)=2025 AND metric_kind='amount'
GROUP BY MONTH(report_month) ORDER BY 月份 LIMIT 12\`\`\`
- 多部门月度收入趋势对比（关键：部门+月份双维度分组）:
\`\`\`sql
SELECT dept_name_norm AS 部门, MONTH(report_month) AS 月份, SUM(amount) AS 含税收入
FROM mgmt_dwd_management_report_monthly
WHERE dept_name_norm IN ('金融事业部','阿里事业部') AND level1_subject LIKE '%含税收入%' AND YEAR(report_month)=2025 AND metric_kind='amount'
GROUP BY dept_name_norm, MONTH(report_month) ORDER BY dept_name_norm, 月份 LIMIT 50\`\`\`
- 客户维度交叉表（客户为行，科目为列 — 用CASE WHEN实现行转列）:
\`\`\`sql
SELECT customer_name_norm AS 客户名称,
  SUM(CASE WHEN level1_subject LIKE '%含税收入%' THEN amount ELSE 0 END) AS 含税收入,
  SUM(CASE WHEN level1_subject LIKE '%律师成本%' THEN amount ELSE 0 END) AS 律师成本,
  ROUND(AVG(CASE WHEN level1_subject LIKE '%毛利率%' THEN amount END)*100,2) AS 毛利率
FROM mgmt_dwd_management_report_monthly
WHERE dept_name_norm IN ('保险事业部','诉责险业务部') AND YEAR(report_month)=2025 AND MONTH(report_month) BETWEEN 1 AND 3
GROUP BY customer_name_norm ORDER BY 含税收入 DESC LIMIT 50\`\`\`
- 多部门多指标矩阵（部门为行，多个指标为列 — 用CASE WHEN实现）:
\`\`\`sql
SELECT dept_name_norm AS 投资企业,
  SUM(CASE WHEN level1_subject LIKE '%含税收入%' THEN amount ELSE 0 END) AS 销售额,
  SUM(CASE WHEN level1_subject LIKE '%律师成本%' THEN amount ELSE 0 END) AS 律师成本,
  ROUND(AVG(CASE WHEN level1_subject LIKE '%毛利率%' THEN amount END)*100,2) AS 毛利率,
  ROUND(AVG(CASE WHEN level1_subject LIKE '%业务利润率%' THEN amount END)*100,2) AS 净利润率
FROM mgmt_dwd_management_report_monthly
WHERE dept_name_norm IN ('金融事业部','阿里事业部','内容平台事业部','本地生活事业部','京东事业部','知识产权事业部','大湾战区','解决方案部','保险事业部','诉责险业务部','增值业务部','烨律通','跃迁')
  AND YEAR(report_month)=2026 AND MONTH(report_month) BETWEEN 1 AND 3
  AND metric_kind='amount'
GROUP BY dept_name_norm ORDER BY 销售额 DESC LIMIT 50\`\`\`
- 重要提醒：如果用户要求"资产周转率""占用资金""前五大客户收入占比"等数据库中不支持的指标，请在SQL中只生成可计算的指标列，并标注说明",

【趋势/走势类查询规则 — 极其重要】
当用户询问"N个月""12个月""趋势""走势""月度变化"时:
- 必须用 GROUP BY MONTH(report_month) 按月分组，返回每月一行（多部门时按 dept_name_norm, MONTH 双维度分组）
- 绝对不能把"N个月"理解为"第N月"！例如"12个月份"是指1-12月全部，不是 MONTH=12
- 趋势查询不要加 LIMIT 1 或只查单月，应返回完整的月度序列`;
}

function buildSqliteSystemPrompt() {
  const depts = db.prepare('SELECT DISTINCT department FROM management_reports ORDER BY department').all().map(r => r.department);
  const cats = db.prepare('SELECT DISTINCT category FROM management_reports ORDER BY category').all().map(r => r.category);
  const years = db.prepare('SELECT DISTINCT year FROM management_reports ORDER BY year').all().map(r => r.year);

  return `你是一位资深财务分析师，服务于公司法务事业部及关联业务线的管理报表分析。

【数据库: management_reports（管理报表）】
每条记录代表一个部门在某年某月某个科目的数值。

字段说明:
  department   TEXT   — 部门/事业部名称
  year         INT    — 财年
  month        INT    — 月份 (1-12)
  category     TEXT   — 一级科目
  subcategory  TEXT   — 二级科目（可能为空）
  client       TEXT   — 客户/子部门名称（可能为空）
  value        REAL   — 金额（元）或比率（百分比数值）
  unit         TEXT   — 单位

【可用部门】（共${depts.length}个）
${depts.join('、')}

【可用科目】（共${cats.length}个）
${cats.join('、')}

【数据年份】${years.join('、')}

【科目体系说明】
收入类: （一）含税收入、销项税
成本类: （四）律师成本
毛利率: （二）毛利率
利润率: （五）业务利润率、（四）业务利润率
运营成本: （五）运营成本（二级科目含: 人力成本、职工薪酬、律师服务费、咨询顾问费、差旅费、业务招待费、办公费、房租物业、折旧及摊销、案件运营费、招投标费等）
管理费用: （六）管理&销售费用（二级科目含: 人力成本、差旅费、房租物业、渠道代理与佣金等）
人员: （六）总人数（二级科目: 运营人数、销售&管理人数）
效率: （七）人均创收、（七/八）人均创利
回款: （九/八）年度回款率
占比: （一）律师成本占收比、（三）运营成本占收入比、（四）管理&销售费用占收入比
附加税: （三）附加税

【SQL 生成规则 — 必须严格遵守】
1. 只生成 SELECT 语句，绝对禁止 INSERT/UPDATE/DELETE/DROP/ALTER/CREATE
2. 必须包含 LIMIT，单次最多 500 行
3. 不要在 SQL 中使用 -- 或 /* */ 注释
4. 所有列别名必须使用中文，例如 revenue AS 营业收入, cost AS 营业成本, gross_profit AS 毛利润, profit_margin AS 利润率, operating_cost AS 运营费用
5. 聚合规则:
   - 收入/成本/费用/利润/人数类科目 → SUM(value)
   - 利润率/毛利率/回款率/占比类科目（含"率""占比""比"）→ AVG(value)
4. 科目筛选用 LIKE（如 category LIKE '%含税收入%'），部门用精确匹配（如 department='金融事业部'）
5. 二级科目用 subcategory 字段（如 subcategory LIKE '%人力%'）
6. 时间: year 和 month 字段（如 WHERE year=2025 AND month BETWEEN 1 AND 6）
7. 除零保护: 涉及除法用 CASE WHEN 或 NULLIF
8. 【计算字段规则】毛利润/毛利必须用收入-成本计算，不能直接用数据库中不存在的字段:
   - 毛利 = SUM(CASE WHEN category LIKE '%含税收入%' THEN value ELSE 0 END) - SUM(CASE WHEN category LIKE '%律师成本%' THEN value ELSE 0 END)
   - 当用户需要"收入、成本、毛利"等多指标时，必须在一条SQL中同时计算这些字段，用CASE WHEN分别聚合
   - 毛利率 = 毛利 / 含税收入 * 100（除零保护）
9. 只输出 SQL 语句，用 \`\`\`sql 包裹，不要任何额外解释

【常见查询示例】
- 各事业部收入排名: SELECT department, SUM(value) AS revenue FROM management_reports WHERE category LIKE '%含税收入%' AND year=2025 GROUP BY department ORDER BY revenue DESC LIMIT 20
- 某部门月度收入趋势: SELECT year, month, SUM(CASE WHEN category LIKE '%含税收入%' THEN value ELSE 0 END) AS revenue, SUM(CASE WHEN category LIKE '%律师成本%' THEN value ELSE 0 END) AS cost, SUM(CASE WHEN category LIKE '%含税收入%' THEN value ELSE 0 END) - SUM(CASE WHEN category LIKE '%律师成本%' THEN value ELSE 0 END) AS gross_profit FROM management_reports WHERE department='金融事业部' AND year=2025 GROUP BY year, month ORDER BY year, month LIMIT 50
- 各部门毛利率: SELECT department, AVG(value) AS margin FROM management_reports WHERE category LIKE '%毛利率%' AND year=2025 GROUP BY department ORDER BY margin DESC LIMIT 20
- 人力成本分析: SELECT department, SUM(value) AS cost FROM management_reports WHERE category LIKE '%运营成本%' AND subcategory LIKE '%人力%' AND year=2025 GROUP BY department ORDER BY cost DESC LIMIT 20
- 综合经营分析: SELECT department, SUM(CASE WHEN category LIKE '%收入%' THEN value ELSE 0 END) AS revenue, SUM(CASE WHEN category LIKE '%成本%' THEN value ELSE 0 END) AS cost, AVG(CASE WHEN category LIKE '%利润率%' THEN value END) AS margin FROM management_reports WHERE year=2025 GROUP BY department ORDER BY revenue DESC LIMIT 20`;
}

/**
 * 调用 DeepSeek API 生成 SQL
 */
async function callDeepSeek(question, options = {}) {
  const systemPrompt = options.compactPrompt || await buildSystemPrompt(question);

  // Support both OpenAI (Authorization: Bearer) and MiMo (api-key) auth headers
  const authHeaders = LLM_PROVIDER === 'mimo'
    ? { 'Content-Type': 'application/json', 'api-key': LLM_API_KEY }
    : { 'Content-Type': 'application/json', 'Authorization': `Bearer ${LLM_API_KEY}` };

  const res = await fetch(LLM_ENDPOINT, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({
      model: LLM_MODEL,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: options.userPrompt || question },
      ],
      temperature: 0,
      max_tokens: options.maxTokens || LLM_SQL_MAX_TOKENS,
      stream: false,
      reasoning_effort: LLM_ENABLE_THINKING ? 'medium' : undefined,
      enable_thinking: LLM_ENABLE_THINKING,
    }),
    signal: options.signal || AbortSignal.timeout(options.timeoutMs || LLM_SQL_TIMEOUT_MS),
  });

  if (!res.ok) {
    const err = await res.text();
    throw new Error(`DeepSeek API 返回 ${res.status}: ${err.slice(0, 200)}`);
  }

  const data = await res.json();
  let content = data.choices?.[0]?.message?.content || '';

  // MiMo reasoning model: if content is empty, try reasoning_content
  if (!content && LLM_PROVIDER === 'mimo') {
    const reasoning = data.choices?.[0]?.message?.reasoning_content || '';
    if (reasoning) {
      console.log('[MiMo深度思考] reasoning_content 长度:', reasoning.length);
      // Try to extract SQL from reasoning content
      const sqlMatch = reasoning.match(/SELECT\s+[\s\S]{20,2000}/i);
      if (sqlMatch) {
        content = sqlMatch[0];
        // Try to find the end of the SQL (LIMIT, ORDER BY, etc.)
        const endMatch = reasoning.match(/SELECT\s+[\s\S]*?(LIMIT\s+\d+|ORDER\s+BY\s+[^\s]+)/i);
        if (endMatch) {
          content = reasoning.slice(reasoning.indexOf('SELECT'), endMatch.index + endMatch[0].length);
        }
      }
      // 如果 reasoning_content 中没有找到 SQL，尝试从 ```sql 标记中提取
      if (!content) {
        const sqlBlockMatch = reasoning.match(/```sql\s*([\s\S]*?)```/);
        if (sqlBlockMatch) content = sqlBlockMatch[1].trim();
      }
    }
  }

  // 提取 SQL（从 ```sql ... ``` 或直接文本中）
  let sql = content;
  const match = content.match(/```sql\s*([\s\S]*?)```/);
  if (match) sql = match[1].trim();
  else {
    // 尝试找到 SELECT 开头
    const selIdx = sql.toUpperCase().indexOf('SELECT');
    if (selIdx >= 0) sql = sql.slice(selIdx);
  }

  // 去掉末尾的 ; 和多余空白
  sql = sql.replace(/;+\s*$/, '').trim();

  if (!sql.toUpperCase().startsWith('SELECT')) {
    // 复杂查询失败：尝试自动简化问题后重试
    if (question.length > 150) {
      console.log('[LLM] 复杂查询未返回有效SQL，尝试简化后重试...');
      const simplified = simplifyComplexQuestion(question);
      if (simplified && simplified !== question) {
        return callDeepSeekSimplified(simplified);
      }
    }
    throw new Error('LLM 未返回有效的 SELECT 语句');
  }

  return sql;
}

/**
 * 简化复杂的长问题，提取核心查询要素
 */
function simplifyComplexQuestion(question) {
  // 提取年份
  const yearMatch = question.match(/20(2[0-9])/);
  const year = yearMatch ? yearMatch[0] : '2026';
  
  // 提取月份范围
  const monthRangeMatch = question.match(/(\d+|一|二|三|四|五|六|七|八|九|十|十一|十二)月(?:到|至)(\d+|一|二|三|四|五|六|七|八|九|十|十一|十二)月/);
  let monthRange = '';
  if (monthRangeMatch) {
    const cnMonths = {'一':1,'二':2,'三':3,'四':4,'五':5,'六':6,'七':7,'八':8,'九':9,'十':10,'十一':11,'十二':12};
    const m1 = cnMonths[monthRangeMatch[1]] || monthRangeMatch[1];
    const m2 = cnMonths[monthRangeMatch[2]] || monthRangeMatch[2];
    monthRange = ` ${m1}-${m2}月`;
  }
  
  // 提取可用部门（只保留数据库中存在的部门）
  const mentionedDepts = VALID_DEPTS.filter(d => question.includes(d));
  const deptStr = mentionedDepts.length > 0 ? mentionedDepts.join('、') : '';
  
  // 提取可用指标
  const availableMetrics = [];
  if (question.includes('含税收入') || question.includes('销售额') || question.includes('主营业务收入')) availableMetrics.push('销售额');
  if (question.includes('毛利率')) availableMetrics.push('毛利率');
  if (question.includes('净利润率') || question.includes('业务利润率')) availableMetrics.push('净利润率');
  if (question.includes('成本') || question.includes('律师成本')) availableMetrics.push('成本');
  if (availableMetrics.length === 0) availableMetrics.push('含税收入');
  
  const metricStr = availableMetrics.join('、');
  
  if (deptStr) {
    return `查询${deptStr}${year}年${monthRange}的${metricStr}`;
  }
  return null; // 无法简化，返回null表示不重试
}

function buildComplexQueryGuidance(question, llmMessage = '') {
  const mentionedDepts = resolveSemanticDepartments(question).map((item) => item.key);
  const matchedMetrics = resolveSemanticMetrics(question).map((item) => item.key);
  const unsupported = getUnsupportedIndicatorsFromKb(question);
  const simplified = simplifyComplexQuestion(question);
  const suggestions = [];
  suggestions.push('?????? 1-3 ????3-6 ???????????????');
  if (mentionedDepts.length > 3) suggestions.push(`????? ${mentionedDepts.length} ????${mentionedDepts.join('?')}?????????`);
  if (matchedMetrics.length > 6) suggestions.push(`????? ${matchedMetrics.length} ????${matchedMetrics.join('?')}???????????`);
  if (unsupported.length > 0) suggestions.push(`?????????????????${unsupported.join('?')}?`);
  if (simplified) suggestions.push(`??????${simplified}`);
  if (llmMessage) suggestions.push(`?????${llmMessage}`);
  return { mentionedDepts, matchedMetrics, unsupported, simplified, suggestions };
}

/**
 * 使用简化后的问题调用LLM（内部辅助函数，不重复加系统提示）
 */
async function callDeepSeekSimplified(question) {
  const systemPrompt = await buildSystemPrompt();
  const authHeaders = LLM_PROVIDER === 'mimo'
    ? { 'Content-Type': 'application/json', 'api-key': LLM_API_KEY }
    : { 'Content-Type': 'application/json', 'Authorization': `Bearer ${LLM_API_KEY}` };

  const res = await fetch(LLM_ENDPOINT, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({
      model: LLM_MODEL,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: question + '。请生成简洁的SQL，只包含可查询的指标。' },
      ],
      temperature: 0,
      max_tokens: LLM_SQL_MAX_TOKENS,
      stream: false,
      reasoning_effort: LLM_ENABLE_THINKING ? 'medium' : undefined,
      enable_thinking: LLM_ENABLE_THINKING,
    }),
    signal: AbortSignal.timeout(LLM_SQL_TIMEOUT_MS),
  });

  if (!res.ok) {
    const err = await res.text();
    throw new Error(`DeepSeek API 返回 ${res.status}: ${err.slice(0, 200)}`);
  }

  const data = await res.json();
  let content = data.choices?.[0]?.message?.content || '';

  // MiMo reasoning model: if content is empty, try reasoning_content
  if (!content && LLM_PROVIDER === 'mimo') {
    const reasoning = data.choices?.[0]?.message?.reasoning_content || '';
    if (reasoning) {
      const sqlMatch = reasoning.match(/SELECT\s+[\s\S]{20,2000}/i);
      if (sqlMatch) {
        content = sqlMatch[0];
        const endMatch = reasoning.match(/SELECT\s+[\s\S]*?(LIMIT\s+\d+|ORDER\s+BY\s+[^\s]+)/i);
        if (endMatch) {
          content = reasoning.slice(reasoning.indexOf('SELECT'), endMatch.index + endMatch[0].length);
        }
      }
      if (!content) {
        const sqlBlockMatch = reasoning.match(/```sql\s*([\s\S]*?)```/);
        if (sqlBlockMatch) content = sqlBlockMatch[1].trim();
      }
    }
  }

  if (!content && LLM_PROVIDER === 'mimo') {
    const reasoning = data.choices?.[0]?.message?.reasoning_content || '';
    if (reasoning) {
      const sqlMatch = reasoning.match(/SELECT\s+[\s\S]{20,500}/i);
      if (sqlMatch) {
        content = sqlMatch[0];
        const endMatch = reasoning.match(/SELECT\s+[\s\S]*?(LIMIT\s+\d+|ORDER\s+BY\s+[^\s]+)/i);
        if (endMatch) {
          content = reasoning.slice(reasoning.indexOf('SELECT'), endMatch.index + endMatch[0].length);
        }
      }
    }
  }

  let sql = content;
  const match = content.match(/```sql\s*([\s\S]*?)```/);
  if (match) sql = match[1].trim();
  else {
    const selIdx = sql.toUpperCase().indexOf('SELECT');
    if (selIdx >= 0) sql = sql.slice(selIdx);
  }

  sql = sql.replace(/;+\s*$/, '').trim();

  if (!sql.toUpperCase().startsWith('SELECT')) {
    throw new Error('LLM 未返回有效的 SELECT 语句');
  }

  return sql;
}

async function generateSqlWithRetries({
  requestId,
  question,
  analysisContext,
  queryPlan,
  logger,
  maxRetries = 2,
} = {}) {
  const retryHistory = [];
  const result = await retryStage({
    stage: 'llm_sql_generation',
    requestId,
    analysisContext,
    timeoutMs: DEFAULT_TIMEOUT_LIMITS.llm_sql_generation,
    maxRetries,
    logger,
    shouldRetry: (error, retryCount) => (
      error?.code === 'LLM_SQL_GENERATION_TIMEOUT' ||
      /NETWORK_ERROR|SQL_ERROR|LLM_SQL_GENERATION_ERROR/.test(String(error?.code || ''))
    ) && retryCount < maxRetries,
    fn: async ({ signal, retryCount }) => {
      const compactPrompt = retryCount > 0
        ? buildCompactSqlPrompt({
            question,
            analysisContext,
            queryPlan,
            repairHistory: retryHistory,
            mode: retryCount === 1 ? 'retry-compact' : 'retry-compact-final',
          })
        : null;
      const sql = await callDeepSeek(question, {
        signal,
        timeoutMs: DEFAULT_TIMEOUT_LIMITS.llm_sql_generation,
        compactPrompt,
        userPrompt: retryCount > 0 ? '请基于给定结构化上下文直接返回一条 SELECT SQL。' : question,
        maxTokens: retryCount > 0 ? Math.min(LLM_SQL_MAX_TOKENS, 1800) : LLM_SQL_MAX_TOKENS,
      });
      retryHistory.push({
        stage: 'llm_sql_generation',
        retryCount,
        mode: compactPrompt ? 'compact' : 'full',
      });
      return { sql, retryHistory };
    },
  });
  return result;
}

// 检查用户原始问题中是否包含数据库不支持的指标（供LLM调用后使用）
function checkUnsupportedIndicators(question) {
  return getUnsupportedIndicatorsFromKb(question);
}

// ============================================================
// SQL 后校验与自动修正 — 修正常见 LLM 错误
// ============================================================
const VALID_DEPTS = ['金融事业二部', '金融事业部', '阿里事业部', '京东事业部', '头条事业部',
  '电商事业部', '出行事业部', '保险事业部', '本地生活事业部', '大湾战区',
  '解决方案部', '知识产权事业部', '内容平台事业部', '增值业务部',
  '诉责险业务部', '烨律通', '跃迁'];

function postValidateAndFixSql(sql, question) {
  let fixed = sql;
  const q = question;
  const fixes = [];
  // 多表 JOIN 检测：涉及多表时，部分硬注入（如裸 metric_kind）会引发列歧义，需跳过
  const isMultiTable = /\bJOIN\b/i.test(fixed);

  // 修正1: 部门名幻觉 — LLM 可能把"金融事业部"写成"保险事业部"等
  // 从用户问题中提取用户实际提到的部门
  const userDepts = VALID_DEPTS.filter(d => q.includes(d));
  // 从 SQL 中提取 LLM 使用的部门
  const sqlDeptMatches = fixed.matchAll(/dept_name_norm\s*(?:IN\s*\(|=)\s*'?([^')]+)/gi);
  for (const m of sqlDeptMatches) {
    const sqlDepts = m[1].split(',').map(s => s.trim().replace(/'/g, ''));
    for (const sd of sqlDepts) {
      if (sd && !VALID_DEPTS.includes(sd)) {
        // LLM 用了不存在的部门名 → 替换为用户提到的第一个部门
        if (userDepts.length > 0) {
          fixed = fixed.replace(new RegExp(`'${sd}'`, 'g'), `'${userDepts[0]}'`);
          fixes.push(`部门名修正: "${sd}" → "${userDepts[0]}"`);
        }
      }
    }
  }

  // 修正2: 用户提到多个部门，但 SQL 只查了一个
  if (userDepts.length >= 2) {
    const hasInClause = /dept_name_norm\s+IN\s*\(/i.test(fixed);
    const singleDeptMatch = fixed.match(/dept_name_norm\s*=\s*'([^']+)'/i);
    if (singleDeptMatch && !hasInClause) {
      const allDeptsStr = userDepts.map(d => `'${d}'`).join(',');
      fixed = fixed.replace(
        /dept_name_norm\s*=\s*'[^']+'/i,
        `dept_name_norm IN (${allDeptsStr})`
      );
      fixes.push(`单部门→多部门: 添加用户提到的所有部门`);
    }
    // 如果有 IN 但部门不全
    const inMatch = fixed.match(/dept_name_norm\s+IN\s*\(([^)]+)\)/i);
    if (inMatch) {
      const sqlDeptsIn = inMatch[1].split(',').map(s => s.trim().replace(/'/g, ''));
      const missingDepts = userDepts.filter(d => !sqlDeptsIn.includes(d));
      if (missingDepts.length > 0) {
        const allDeptsStr = userDepts.map(d => `'${d}'`).join(',');
        fixed = fixed.replace(
          /dept_name_norm\s+IN\s*\([^)]+\)/i,
          `dept_name_norm IN (${allDeptsStr})`
        );
        fixes.push(`补全缺失部门: ${missingDepts.join(', ')}`);
      }
      // 检查 SQL 中的部门是否都是用户提到的（排除幻觉部门）
      const hallucinatedDepts = sqlDeptsIn.filter(d => !userDepts.includes(d) && VALID_DEPTS.includes(d));
      if (hallucinatedDepts.length > 0) {
        const allDeptsStr = userDepts.map(d => `'${d}'`).join(',');
        fixed = fixed.replace(
          /dept_name_norm\s+IN\s*\([^)]+\)/i,
          `dept_name_norm IN (${allDeptsStr})`
        );
        fixes.push(`移除幻觉部门: ${hallucinatedDepts.join(', ')}`);
      }
    }
  }

  // 修正3: 趋势查询但缺少 GROUP BY MONTH（智能插入，不破坏已有列）
  const isTrend = q.includes('趋势') || q.includes('走势') || q.includes('月度') ||
                  q.includes('12个月') || q.includes('各月') || q.includes('每个月') || q.includes('逐月');
  if (isTrend && /report_month/.test(fixed)) {
    // 透视/交叉表查询：月份已经以“列”形式存在（CASE WHEN MONTH(...) ... END AS `1月`）。
    // 此时 GROUP BY 应按行维度（客户/部门）分组，绝不能追加 MONTH(report_month)，否则会破坏透视。
    const isPivot = /CASE\s+WHEN[\s\S]*?MONTH\s*\(\s*report_month\s*\)\s*=/i.test(fixed)
      || /AS\s+[`']?\d+\s*月[`']?/i.test(fixed)
      || /MONTH\s*\(\s*report_month\s*\)\s+BETWEEN\s+\d+\s+AND\s+\d+/i.test(fixed);
    if (!isPivot) {
    const hasMonthGroup = /GROUP\s+BY.*MONTH\s*\(/i.test(fixed);
    const hasSingleMonth = /MONTH\s*\(\s*report_month\s*\)\s*=\s*\d+/i.test(fixed);
    if (!hasMonthGroup && hasSingleMonth) {
      // 把 MONTH(report_month)=N 改为 GROUP BY MONTH(report_month)
      fixed = fixed.replace(/\s*AND\s*MONTH\s*\(\s*report_month\s*\)\s*=\s*\d+/gi, '');
      // 在已有 GROUP BY 后追加 , MONTH(report_month)；或新建
      const gbMatch = fixed.match(/GROUP\s+BY\s+(.+?)(?=\s*(?:ORDER\s+BY|LIMIT|$))/is);
      if (gbMatch) {
        const existingCols = gbMatch[1].trim();
        if (!/MONTH\s*\(\s*report_month\s*\)/i.test(existingCols)) {
          fixed = fixed.replace(/(GROUP\s+BY\s+.+?)(?=\s*(?:ORDER\s+BY|LIMIT|$))/is,
            `$1, MONTH(report_month)`);
          fixes.push(`趋势修正: GROUP BY 添加 MONTH(report_month)`);
        }
      } else if (/ORDER\s+BY/i.test(fixed)) {
        fixed = fixed.replace(/ORDER\s+BY/i, 'GROUP BY MONTH(report_month) ORDER BY');
        fixes.push(`趋势修正: 新增 GROUP BY MONTH(report_month)`);
      } else {
        fixed = fixed.replace(/\s*LIMIT\s+\d+/i, ' GROUP BY MONTH(report_month) LIMIT 500');
        fixes.push(`趋势修正: 末尾添加 GROUP BY MONTH(report_month)`);
      }
    }
    // 如果趋势查询有 GROUP BY 但没有 MONTH，且不是单月精确查询
    if (!hasMonthGroup && !hasSingleMonth && /GROUP\s+BY/i.test(fixed)) {
      const gbMatch2 = fixed.match(/GROUP\s+BY\s+(.+?)(?=\s*(?:ORDER\s+BY|LIMIT|$))/is);
      if (gbMatch2) {
        const cols = gbMatch2[1].trim();
        if (!/MONTH\s*\(\s*report_month\s*\)/i.test(cols)) {
          fixed = fixed.replace(/(GROUP\s+BY\s+.+?)(?=\s*(?:ORDER\s+BY|LIMIT|$))/is,
            `$1, MONTH(report_month)`);
          fixes.push(`趋势修正: GROUP BY 补充 MONTH(report_month)`);
        }
      }
    }
    } // end if (!isPivot)
  }

  // 修正4: 含税收入查询缺少 metric_kind='amount' 过滤（多表 JOIN 时不自动注入，避免列歧义）
  if (!isMultiTable && (q.includes('含税收入') || q.includes('收入'))) {
    if (/level1_subject\s+LIKE\s+'%含税收入%'/i.test(fixed) && !/metric_kind/i.test(fixed)) {
      fixed = fixed.replace(
        /(WHERE\s+level1_subject\s+LIKE\s+'%含税收入%')/i,
        "$1 AND metric_kind='amount'"
      );
      fixes.push(`添加 metric_kind='amount' 过滤`);
    }
  }

  // 修正4b: 管报金额类指标未加 is_summary_row=1 → 自动补上，避免「总额+明细」翻倍
  // 触发：单表 t_fact 场景，SQL 含 level1_subject LIKE '%含税收入%' 或 '%律师成本%' 且为金额聚合(SUM amount)，
  //       但未出现 is_summary_row=1 过滤。
  if (!isMultiTable && /mgmt_dwd_management_report_monthly/i.test(fixed)) {
    const hasAmtSubj = /level1_subject\s+LIKE\s+'%(?:含税收入|律师成本|收入|成本|费用)%/i.test(fixed);
    const hasSummaryFilter = /is_summary_row\s*=\s*1/i.test(fixed);
    const hasDetailFilter = /is_summary_row\s*=\s*0/i.test(fixed);
    const isAggAmount = /SUM\s*\(\s*amount\s*\)/i.test(fixed) || /SUM\s*\(\s*CASE\s+WHEN[\s\S]*?THEN\s+amount/i.test(fixed);
    const usesCustomerDimension = /customer_name_norm/i.test(fixed);
    if (hasAmtSubj && !hasSummaryFilter && !hasDetailFilter && isAggAmount && !usesCustomerDimension) {
      // 在第一个 level1_subject LIKE 条件后追加 AND is_summary_row=1
      const replDone = fixed.replace(
        /(WHERE[\s\S]*?level1_subject\s+LIKE\s+'%[^']*%')/i,
        (m) => m + " AND is_summary_row=1"
      );
      if (replDone !== fixed) {
        fixed = replDone;
        fixes.push(`管报修正: 金额指标自动加 is_summary_row=1（防翻倍）`);
      }
    }
    if (hasSummaryFilter && hasDetailFilter) {
      if (usesCustomerDimension) {
        fixed = fixed.replace(/\s+AND\s+is_summary_row\s*=\s*1/gi, '');
        fixes.push('customer detail fix: drop conflicting is_summary_row=1');
      } else {
        fixed = fixed.replace(/\s+AND\s+is_summary_row\s*=\s*0/gi, '');
        fixes.push('summary fix: drop conflicting is_summary_row=0');
      }
    }
  }

  // 修正5: 交叉表查询中全局 metric_kind='amount' 会过滤掉比率行（如毛利率）
  // 当SQL中同时包含金额类CASE WHEN和比率类CASE WHEN时，移除全局 metric_kind 过滤
  const hasAmountCase = /CASE\s+WHEN.*level1_subject\s+LIKE\s+'%[^']*(?:收入|成本|费用)[^']*%'.*THEN\s+amount/i.test(fixed);
  const hasRatioCase = /CASE\s+WHEN.*level1_subject\s+LIKE\s+'%[^']*(?:毛利率|利润率|比率)[^']*%'.*THEN\s+amount/i.test(fixed);
  if (hasAmountCase && hasRatioCase) {
    const hasGlobalMetricKind = /\s+AND\s+metric_kind\s*=\s*'\w+'/i.test(fixed);
    if (hasGlobalMetricKind) {
      fixed = fixed.replace(/\s+AND\s+metric_kind\s*=\s*'\w+'/i, '');
      // 为金额类CASE WHEN添加 metric_kind='amount' 到内部
      fixed = fixed.replace(
        /CASE\s+WHEN\s+(level1_subject\s+LIKE\s+'%[^']*(?:收入|成本|费用)[^']*%')\s+THEN\s+amount\s+ELSE\s+0\s+END/gi,
        "CASE WHEN $1 AND metric_kind='amount' THEN amount ELSE 0 END"
      );
      // 为比率类CASE WHEN添加 metric_kind='ratio' 到内部
      fixed = fixed.replace(
        /CASE\s+WHEN\s+(level1_subject\s+LIKE\s+'%[^']*(?:毛利率|利润率|比率)[^']*%')\s+THEN\s+amount\s+END/gi,
        "CASE WHEN $1 AND metric_kind='ratio' THEN amount END"
      );
      fixes.push(`交叉表修正: 移除全局 metric_kind 过滤，改为 CASE WHEN 内部分别判断`);
    }
  }

  // 修正6: 月份范围修正 — 用户说"1月到三月"但 SQL 生成 BETWEEN 1 AND 12
  const monthRangeMatch = q.match(/(\d+)\s*月\s*到\s*(\d+|三|二|一|四|五|六|七|八|九|十|十一|十二)\s*月/);
  if (monthRangeMatch) {
    const startMonth = parseInt(monthRangeMatch[1]);
    let endMonth = monthRangeMatch[2];
    // 中文月份转换
    const cnMonths = {'一':1,'二':2,'三':3,'四':4,'五':5,'六':6,'七':7,'八':8,'九':9,'十':10,'十一':11,'十二':12};
    if (cnMonths[endMonth]) endMonth = cnMonths[endMonth];
    else endMonth = parseInt(endMonth);
    
    if (!isNaN(startMonth) && !isNaN(endMonth) && startMonth <= endMonth) {
      // 检查 SQL 中的月份范围
      const sqlMonthRange = fixed.match(/MONTH\s*\(\s*report_month\s*\)\s+BETWEEN\s+(\d+)\s+AND\s+(\d+)/i);
      if (sqlMonthRange) {
        const sqlStart = parseInt(sqlMonthRange[1]);
        const sqlEnd = parseInt(sqlMonthRange[2]);
        if (sqlStart !== startMonth || sqlEnd !== endMonth) {
          fixed = fixed.replace(
            /MONTH\s*\(\s*report_month\s*\)\s+BETWEEN\s+\d+\s+AND\s+\d+/i,
            `MONTH(report_month) BETWEEN ${startMonth} AND ${endMonth}`
          );
          fixes.push(`月份范围修正: ${sqlStart}-${sqlEnd} → ${startMonth}-${endMonth}`);
        }
      }
    }
  }

  // 修正7: "法羽"部门映射 — 法羽 = 保险事业部 + 诉责险业务部（或 dept_analysis='法羽'）
  if (q.includes('法羽')) {
    const fayuDepts = ['保险事业部', '诉责险业务部'];
    const fayuDeptsStr = fayuDepts.map(d => `'${d}'`).join(',');

    // 已正确使用 dept_analysis='法羽'（含可选表别名，如 a.dept_analysis）→ 跳过
    if (/(\w+\.)?dept_analysis\s*=\s*'法羽'/i.test(fixed) || /(\w+\.)?dept_analysis\s+IN\s*\([^)]*法羽[^)]*\)/i.test(fixed)) {
      // 已经正确
    }
    // SQL 里用了 dept_analysis 但值不对 → 保留表别名修正为 '法羽'（避免破坏 JOIN）
    else if (/(\w+\.)?dept_analysis/.test(fixed)) {
      fixed = fixed.replace(/(\w+\.)?dept_analysis\s*=\s*'[^']+'/gi,
        (m, alias) => `${alias || ''}dept_analysis='法羽'`);
      fixed = fixed.replace(/(\w+\.)?dept_analysis\s+IN\s*\([^)]+\)/gi,
        (m, alias) => `${alias || ''}dept_analysis IN ('法羽')`);
      fixes.push(`法羽部门修正: dept_analysis → '法羽'（保留表别名）`);
    }
    // 旧式 dept_name_norm 写法（单表场景）
    else {
      const inMatch = fixed.match(/dept_name_norm\s+IN\s*\(([^)]+)\)/i);
      if (inMatch) {
        const sqlDepts = inMatch[1].split(',').map(s => s.trim().replace(/'/g, ''));
        const isFayuCorrect = fayuDepts.every(d => sqlDepts.includes(d)) && sqlDepts.length === fayuDepts.length;
        if (!isFayuCorrect) {
          fixed = fixed.replace(
            /dept_name_norm\s+IN\s*\([^)]+\)/i,
            `dept_name_norm IN (${fayuDeptsStr})`
          );
          fixes.push(`法羽部门修正: 替换为保险事业部+诉责险业务部`);
        }
      }
      const singleMatch = fixed.match(/dept_name_norm\s*=\s*'([^']+)'/i);
      if (singleMatch) {
        fixed = fixed.replace(
          /dept_name_norm\s*=\s*'[^']+'/i,
          `dept_name_norm IN (${fayuDeptsStr})`
        );
        fixes.push(`法羽部门修正: 单部门→多部门 IN(${fayuDeptsStr})`);
      }
    }
  }

  if (fixes.length > 0) {
    console.log('[SQL后校验] 应用了', fixes.length, '个修正:', fixes.join('; '));
  }

  // 修正8: 检查用户是否要求了数据库中不支持的指标
  const unsupportedIndicators = [];
  const unsupportedMappings = {
    '资产周转率': '需要"应收账款期末余额"字段，数据库中不存在',
    '应收账款周转率': '需要"应收账款期末余额"字段，数据库中不存在',
    '占用资金': '需要"应收账款、应付账款、应付职工薪酬"字段，数据库中不存在',
    '前五大客户': '需要按客户聚合排序，customer_name_norm 是客户名称，非投资企业维度',
    '前5大客户': '需要按客户聚合排序，customer_name_norm 是客户名称，非投资企业维度',
    '净资产': '资产负债表字段未接入当前表',
    '总资产': '资产负债表字段未接入当前表',
    '资产负债率': '资产负债表字段未接入当前表',
    '存货周转率': '需要存货数据，数据库中不存在',
    '流动比率': '需要流动资产/流动负债，数据库中不存在',
    '速动比率': '需要速动资产/流动负债，数据库中不存在',
  };
  for (const [indicator, reason] of Object.entries(unsupportedMappings)) {
    if (q.includes(indicator)) {
      unsupportedIndicators.push(`${indicator}（${reason}）`);
    }
  }
  let warnings = [];
  if (unsupportedIndicators.length > 0) {
    warnings.push(`以下指标在当前数据库中无法计算：${unsupportedIndicators.join('、')}。已为您生成其他可查询指标。`);
  }
  // 检查用户要求的企业/部门是否不在数据库中
  const userMentionedEntities = q.match(/(?:宝单侠|品维|亿中达|星法云|律创数科|百信诚|贵州律通|公法)/g);
  if (userMentionedEntities && userMentionedEntities.length > 0) {
    warnings.push(`您提到的以下实体不在数据库部门列表中：${[...new Set(userMentionedEntities)].join('、')}。数据库中可用的部门为：${VALID_DEPTS.join('、')}。`);
  }

  // 修正9: SQL 截断检测 — LLM 输出被截断时（缺少结尾关键字），标记为不可用
  const trimmed = fixed.trim();
  const truncationIndicators = [
    /\bAND\s*$/i,                    // 以 AND 结尾（未写完条件）
    /\bOR\s*$/i,                     // 以 OR 结尾
    /\bWHERE\s*$/i,                  // 以 WHERE 结尾
    /\bSELECT\s+[\w\s,()]*$/i,       // SELECT 后只有列定义，无 FROM
    /\bCASE\s+WHEN.*THEN\s*$/i,      // CASE WHEN 未闭合
    /\bSUM\s*\([^)]*$/i,             // SUM( 未闭合
  ];
  const isTruncated = truncationIndicators.some(re => re.test(trimmed));
  if (isTruncated) {
    console.log('[SQL后校验] ⚠️ 检测到SQL可能被截断:', trimmed.slice(-80));
    fixes.push('SQL截断警告: LLM输出不完整');
    // 不阻止执行 — validateSql 会做基础检查，DB报错比静默返回空更安全
  }

  // 修正10: 语法安全网 — 修复 GROUP BY 中缺失的逗号等常见语法错误
  // 例: "GROUP BY MONTH(report_month) customer_name_norm" → "GROUP BY MONTH(report_month), customer_name_norm"
  let syntaxFixed = false;
  
  // 10a: GROUP BY 中两个“真实列”之间缺逗号才修复；绝不把 ORDER/LIMIT 等子句关键字当列
  // 例: "GROUP BY MONTH(report_month) customer_name_norm" → "GROUP BY MONTH(report_month), customer_name_norm"
  // 注意：原正则 [\w...] 会把 ORDER 的字母也吃进“列名”，误插入 ", BY"；这里改用显式关键字黑名单。
  const CLAUSE_KW = 'ORDER|LIMIT|HAVING|OFFSET|WHERE|FROM|BY|GROUP|SELECT|ON|AND|OR';
  const gbMissingComma = new RegExp(
    'GROUP\\s+BY\\s+' +
    '((?:[\\w`]+\\s*\\([^)]*\\)|[\\w`]+)(?:\\s*,\\s*(?:[\\w`]+\\s*\\([^)]*\\)|[\\w`]+))*)' + // 已逗号分隔的列清单
    '\\s+' +
    `((?!${CLAUSE_KW})\\w[\\w\`]*)` + // 紧邻的“孤儿列”，且不能是子句关键字
    `(?=\\s+(?:${CLAUSE_KW})|;|$)`,
    'gi'
  );
  fixed = fixed.replace(gbMissingComma, (m, cols, orphan) => {
    syntaxFixed = true;
    return `GROUP BY ${cols.trim()}, ${orphan.trim()}`;
  });
  if (syntaxFixed) {
    fixes.push('语法修复: GROUP BY 缺失逗号已补全');
  }
  // 10b: SELECT 列表中 CASE WHEN 缺少 END
  const caseCount = (fixed.match(/CASE\s+WHEN/gi) || []).length;
  const endCount = (fixed.match(/END\s*(?:\)|,|\s+FROM|\s+AS|\s+$)/gi) || []).length;
  if (caseCount > endCount) {
    // 尝试在合理位置补 END（简单启发式）
    fixed = fixed.replace(/(\)\s+AS\s+`[^`]+`)/g, '$1 END');
    fixed = fixed.replace(/(\)\s+AS\s+\w+)/g, '$1 END');
    syntaxFixed = true;
    fixes.push('语法修复: 补全缺失的 CASE END');
  }
  if (syntaxFixed) {
    fixes.push('语法安全网: 自动修复常见SQL语法错误');
  }

  // 修正10c: 透视表 ORDER BY/HAVING 引用聚合列别名（如 `1月`）在 MariaDB 会报
  // "Reference '1月' not supported (reference to group function)"。
  // 把 ORDER BY / HAVING 中的透视别名替换回 LLM 写出的完整 SUM(CASE...) 表达式
  // （MariaDB 允许在 ORDER BY 中直接写聚合表达式，但不允许引用聚合别名）。
  const pivotDefs = [...fixed.matchAll(
    /(SUM\s*\(\s*CASE\s+WHEN\s+MONTH\s*\(\s*[\w.]*report_month\s*\)\s*=\s*\d+\s+THEN\s+[\w.]+\s+ELSE\s+0\s+END\s*\))\s+AS\s+`?(\d+月)`?/gi
  )];
  if (pivotDefs.length > 0) {
    const pivotMap = {};
    for (const m of pivotDefs) pivotMap[m[2]] = m[1]; // label -> full SUM(CASE...)
    const replaceIn = (clause) => {
      let r = clause;
      for (const [label, expr] of Object.entries(pivotMap)) {
        r = r.replace(new RegExp('`?' + label + '`?', 'g'), expr);
      }
      return r;
    };
    // 只在 ORDER BY / HAVING 子句范围内替换，绝不碰 SELECT 中的 AS 定义
    if (/ORDER\s+BY/i.test(fixed)) {
      fixed = fixed.replace(/(ORDER\s+BY\s+[\s\S]*?)(?=\s*(?:LIMIT|$))/i,
        (whole, ob) => replaceIn(ob));
    }
    if (/HAVING/i.test(fixed)) {
      fixed = fixed.replace(/(HAVING\s+[\s\S]*?)(?=\s*(?:ORDER\s+BY|LIMIT|$))/i,
        (whole, hv) => replaceIn(hv));
    }
    fixes.push('透视ORDER BY/HAVING修正: 聚合列别名还原为完整CASE表达式');
  }

  return { sql: fixed, fixes, warnings };
}

/**
 * 调用 DeepSeek API 解析对比分析意图
 * 返回 { isComparison, year, month, mode, message } 或 null
 */
async function parseComparisonIntent(question) {
  if (!LLM_ENABLED) return null;

  // 本地关键词快速判断，避免不必要的 API 调用
  // 如果用户提到"图/图表/画图/可视化/趋势图/折线图/柱状图"，说明要的是图表，不走报表路径
  const hasChartKeyword = /图|图表|画图|可视化|趋势图|折线图|柱状图|饼图|雷达图|graphic|chart|plot|graph/.test(question);
  
  const hasComparison = /环比|同比|对比|相比|较上|比上|较去|比去|趋势比较|增减|涨跌|变化|comparison|compare|mom|yoy|qoq/.test(question);
  const isTimeRef = /上月|上季|上年|去年|同期|季度|累计|YTD|report|报表/.test(question);
  
  // 明确要图表 → 不走报表
  if (hasChartKeyword) {
    return null;
  }
  
  if (!hasComparison && !isTimeRef) {
    return null;
  }

  const prompt = `根据用户问题提取对比分析的参数。

【重要】以下情况不走对比分析报表，输出 {"isComparison":false}：
- 用户提到"图"、"图表"、"画图"、"可视化"、"趋势图"、"折线图"、"柱状图"等（这些是图表请求，不是报表请求）
- 用户只是问排名、排序、最高最低（这些是普通查询）

模式代码：
- mom: 月环比（本月vs上月）
- yoy_month: 月同比（本月vs去年同月）  
- qoq: 季环比（本季vs上季）
- qoy: 季同比（本季vs去年同季）
- yoy: 年同比（今年vs去年全年）
- yoy_cum: 年累计同比

默认值：year=2025, month=最新有数据的月份（12月）
如果用户没有明确指定年月，使用默认值。

只输出JSON格式（不要其他任何文字）：
{"isComparison":true,"year":2025,"month":12,"mode":"mom","sub":"筛选词"}

如果问题完全不是对比类问题，或用户要图表/可视化，输出：
{"isComparison":false}`;

  try {
    const authHeaders2 = LLM_PROVIDER === 'mimo'
      ? { 'Content-Type': 'application/json', 'api-key': LLM_API_KEY }
      : { 'Content-Type': 'application/json', 'Authorization': `Bearer ${LLM_API_KEY}` };
    const res = await fetch(LLM_ENDPOINT, {
      method: 'POST',
      headers: authHeaders2,
      body: JSON.stringify({
        model: LLM_MODEL,
        messages: [
          { role: 'system', content: '你是JSON输出器。只输出JSON，不输出解释。' },
          { role: 'user', content: prompt + '\n\n问题：' + question },
        ],
        temperature: 0,
        max_tokens: 1024,
        stream: false,
        reasoning_effort: LLM_ENABLE_THINKING ? 'low' : undefined,
        enable_thinking: LLM_ENABLE_THINKING,
      }),
      signal: AbortSignal.timeout(LLM_JSON_TIMEOUT_MS),
    });

    if (!res.ok) throw new Error('API error');
    const data = await res.json();
    const content = (data.choices?.[0]?.message?.content || '').trim();

    // 提取 JSON
    const jsonMatch = content.match(/\{[\s\S]*\}/);
    if (!jsonMatch) return null;
    return JSON.parse(jsonMatch[0]);
  } catch (e) {
    console.log('意图解析失败（回退到SQL模式）:', e.message);
    return null;
  }
}

// ============================================================
// Excel 序列日期转换
function excelSerialToDate(serial) {
  if (typeof serial !== 'number') return null;
  // Excel 日期序列: 1 = 1900-01-01 (with the 1900 leap year bug)
  const jsDate = new Date((serial - 25569) * 86400 * 1000);
  return { year: jsDate.getFullYear(), month: jsDate.getMonth() + 1 };
}

// ============================================================
// SQL Safety Validator — Upgraded to AST-level validation (#30)
// Falls back to legacy regex validation if AST parser fails
// ============================================================
const FORBIDDEN = ['INSERT', 'UPDATE', 'DELETE', 'DROP', 'ALTER', 'CREATE', 'TRUNCATE', 'GRANT', 'REVOKE', 'MERGE', 'EXEC', 'EXECUTE', 'CALL', 'INTO OUTFILE', 'INTO DUMPFILE', 'LOAD_FILE', 'BENCHMARK', 'SLEEP', 'ATTACH', 'DETACH', 'VACUUM', 'REINDEX'];

function validateSql(sql) {
  // Try AST-level validation first
  try {
    const result = astValidateSql(sql);
    if (result && result.valid) {
      return result.sql;
    }
  } catch (astErr) {
    // If AST validator throws, fall through to legacy validation
    console.log('AST validator error, falling back to regex:', astErr.message);
  }

  // Legacy regex-based validation (fallback)
  let t = sql.trim();
  const upper = t.toUpperCase();

  if (!upper.startsWith('SELECT')) throw { status: 422, message: '仅允许 SELECT 查询' };

  for (const kw of FORBIDDEN) {
    if (new RegExp('\\b' + kw + '\\b', 'i').test(t)) throw { status: 422, message: `禁止的 SQL 操作: ${kw}` };
  }

  if (upper.includes('UNION')) throw { status: 422, message: 'UNION 查询被禁止' };

  const semicolons = (t.match(/;/g) || []).length;
  if (semicolons > 1) throw { status: 422, message: '禁止多语句查询' };
  if (semicolons === 1 && !t.endsWith(';') && t.lastIndexOf(';') < t.length - 2) {
    throw { status: 422, message: '禁止多语句查询' };
  }

  // 5. 移除注释（-- 行注释和 /* */ 块注释），注释常用于 SQL 注入，直接移除而非抛错
  t = t.replace(/\/\*[\s\S]*?\*\//g, '');           // 移除块注释
  t = t.replace(/\s--\s.*$/gm, '');                   // 移除 -- 行注释（标准格式）
  t = t.trim();

  if (/0x[0-9a-fA-F]{4,}/i.test(t) || /\bchar\s*\(/i.test(t)) {
    throw { status: 422, message: '禁止编码注入' };
  }

  if (/\bPRAGMA\b/i.test(t)) throw { status: 422, message: '禁止 PRAGMA 指令' };

  let f = t;
  if (!/LIMIT\s+\d+/i.test(f)) f += ' LIMIT 100';
  f = f.replace(/LIMIT\s+(\d+)/i, (_, n) => 'LIMIT ' + Math.min(parseInt(n), 1000));

  const fromMatch = f.match(/FROM\s+(\w+)/i);
  if (fromMatch && !ALLOWED_TABLES.includes(fromMatch[1].toLowerCase())) {
    throw { status: 422, message: `不允许查询表: ${fromMatch[1]}` };
  }

  return f;
}

// ============================================================
// Excel 解析 — 管报格式自动识别
// ============================================================
function parseManagementReport(buffer, sheetName) {
  const wb = XLSX.read(buffer, { type: 'buffer' });
  if (!wb.SheetNames.includes(sheetName)) throw { status: 400, message: `找不到工作表: ${sheetName}。可用: ${wb.SheetNames.join(', ')}` };

  const ws = wb.Sheets[sheetName];
  const data = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '' });

  if (data.length < 2) throw { status: 400, message: 'Excel 至少需要表头行 + 数据行' };

  const header = data[0];
  // Detect month columns (Excel serial dates in header row)
  const monthCols = [];
  header.forEach((h, i) => {
    const date = excelSerialToDate(h);
    if (date && date.year >= 2020 && date.year <= 2030) {
      monthCols.push({ index: i, ...date });
    }
  });

  if (monthCols.length === 0) throw { status: 400, message: '未识别到月份列（表头需为日期格式）' };

  // Detect year (from sheet name or month columns)
  const yearMatch = sheetName.match(/(20\d{2})/);
  const sheetYear = yearMatch ? parseInt(yearMatch[1]) : monthCols[0].year;

  // Parse data rows
  const rows = [];
  for (let r = 1; r < data.length; r++) {
    const row = data[r];
    const department = String(row[0] || row[4] || '').trim();
    const category = String(row[5] || '').trim();
    const subcategory = String(row[6] || '').trim();
    const client = String(row[7] || '').trim();
    const unit = String(row[2] || '元').trim();

    if (!department || !category) continue;

    for (const mc of monthCols) {
      const val = parseFloat(row[mc.index]);
      if (!isNaN(val) && val !== 0) {
        rows.push({
          department: department.replace(/\s+/g, ''),
          year: sheetYear,
          month: mc.month,
          category,
          subcategory,
          client,
          value: val,
          unit,
        });
      }
    }
  }

  return { rows, months: monthCols.length, departments: [...new Set(rows.map(r => r.department))], categories: [...new Set(rows.map(r => r.category))], sheetName, year: sheetYear };
}

// ============================================================
// API: 上传并导入 Excel
// ============================================================
app.post('/api/import-excel', upload.single('file'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: '请选择 Excel 文件' });

    const sheetName = req.body.sheet || '';
    const wb = XLSX.read(req.file.buffer, { type: 'buffer' });
    const sheets = wb.SheetNames;
    const targetSheet = sheetName || sheets[0];

    if (!sheets.includes(targetSheet)) {
      return res.status(400).json({ error: `找不到工作表 "${targetSheet}"。可用: ${sheets.join(', ')}`, sheets });
    }

    // 清空旧数据
    const clearMode = req.body.clear || 'true';
    if (clearMode === 'true') {
      db.prepare('DELETE FROM management_reports').run();
    }

    const result = parseManagementReport(req.file.buffer, targetSheet);

    const insertStmt = db.prepare('INSERT INTO management_reports (department, year, month, category, subcategory, client, value, unit) VALUES (?,?,?,?,?,?,?,?)');
    let count = 0;
    for (const row of result.rows) {
      insertStmt.run(row.department, row.year, row.month, row.category, row.subcategory, row.client, row.value, row.unit);
      count++;
    }

    const total = db.prepare('SELECT COUNT(*) AS c FROM management_reports').get()?.c || 0;

    res.json({
      success: true,
      imported: count,
      total,
      sheet: targetSheet,
      year: result.year,
      months: result.months,
      departments: result.departments.length,
      categories: result.categories.length,
      sheets,
    });
  } catch (e) {
    res.status(e.status || 500).json({ error: e.message || '导入失败' });
  }
});

// 预览 Excel 结构（不导入）
app.post('/api/preview-excel', upload.single('file'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: '请选择文件' });
    const wb = XLSX.read(req.file.buffer, { type: 'buffer' });
    const sheets = wb.SheetNames.map(name => {
      const ws = wb.Sheets[name];
      const data = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '' });
      const header = data[0] || [];
      const monthCols = [];
      header.forEach((h, i) => {
        const d = excelSerialToDate(h);
        if (d) monthCols.push(`${d.year}-${String(d.month).padStart(2, '0')}`);
      });
      return { name, rows: data.length - 1, months: monthCols.length, monthRange: monthCols.length > 0 ? `${monthCols[0]} ~ ${monthCols[monthCols.length - 1]}` : '无' };
    });
    res.json({ sheets, fileSize: req.file.size });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// 获取可用科目和部门
app.get('/api/accounts', async (_, res) => {
  try {
    const depts = db.prepare('SELECT DISTINCT department FROM management_reports ORDER BY department').all();
    const cats = db.prepare('SELECT DISTINCT category FROM management_reports ORDER BY category').all();
    const years = db.prepare('SELECT DISTINCT year FROM management_reports ORDER BY year').all();
    res.json({
      departments: depts.map(r => r.department),
      categories: cats.map(r => r.category),
      years: years.map(r => r.year),
    });
  } catch (e) { res.json({ departments: [], categories: [], years: [] }); }
});

// ============================================================
// Query Engine — 管报数据
// ============================================================
function queryEngine(q) {
  q = q.toLowerCase();
  const isMysql = (process.env.DB_TYPE || 'sqlite').toLowerCase().includes('mysql') || (process.env.DB_TYPE || '').toLowerCase() === 'mariadb';

  // MariaDB mode: use real tables (mgmt_dwd_management_report_monthly, mgmt_bi_department_kpi_monthly)
  if (isMysql) {
    const T = 'mgmt_dwd_management_report_monthly'; // main table
    const K = 'mgmt_bi_department_kpi_monthly';      // KPI summary table

    // 收入查询
    if ((q.includes('收入') || q.includes('营收')) && !q.includes('成本') && !q.includes('费用') && !q.includes('利润') && !q.includes('率')) {
      const dept = extractDeptMysql(q);
      const deptCond = dept ? `AND dept_name_norm='${dept}'` : '';
      const yearCond = q.includes('2024') ? 'AND YEAR(report_month)=2024' : q.includes('2025') ? 'AND YEAR(report_month)=2025' : q.includes('2026') ? 'AND YEAR(report_month)=2026' : '';
      return {
        sql: `SELECT dept_name_norm AS 部门, DATE_FORMAT(report_month,'%Y-%m') AS 月份, SUM(amount) AS 收入 FROM ${T} WHERE level1_subject LIKE '%含税收入%' AND metric_kind='amount' ${deptCond} ${yearCond} GROUP BY dept_name_norm, report_month ORDER BY report_month, 收入 DESC LIMIT 50`,
        type: 'line', label: '含税收入 (元)'
      };
    }

    // 部门KPI对比（使用BI汇总表，快速高效）
    if (q.includes('部门') || q.includes('对比') || q.includes('排名') || q.includes('哪个') || q.includes('事业部') || q.includes('战区') || q.includes('kpi') || q.includes('概览') || q.includes('汇总')) {
      const year = q.includes('2024') ? 2024 : q.includes('2025') ? 2025 : q.includes('2026') ? 2026 : 2025;
      return {
        sql: `SELECT dept_name_norm AS 部门, SUM(revenue) AS 收入, SUM(cost) AS 成本, SUM(gross_profit) AS 毛利, ROUND(AVG(gross_margin)*100,2) AS 毛利率百分比, SUM(net_profit) AS 净利润, ROUND(AVG(net_margin)*100,2) AS 净利润率百分比 FROM ${K} WHERE YEAR(report_month)=${year} GROUP BY dept_name_norm ORDER BY 收入 DESC LIMIT 20`,
        type: 'bar', label: `${year}年 部门KPI对比`
      };
    }

    // 毛利率
    if (q.includes('毛利率') || (q.includes('毛利') && !q.includes('成本'))) {
      const dept = extractDeptMysql(q);
      const deptCond = dept ? `AND dept_name_norm='${dept}'` : '';
      return {
        sql: `SELECT dept_name_norm AS 部门, DATE_FORMAT(report_month,'%Y-%m') AS 月份, AVG(amount) AS 毛利率 FROM ${T} WHERE level1_subject LIKE '%毛利率%' ${deptCond} GROUP BY dept_name_norm, report_month ORDER BY report_month LIMIT 50`,
        type: 'line', label: '毛利率'
      };
    }

    // 利润率
    if (q.includes('利润率') || q.includes('业务利润')) {
      const dept = extractDeptMysql(q);
      const deptCond = dept ? `AND dept_name_norm='${dept}'` : '';
      return {
        sql: `SELECT dept_name_norm AS 部门, DATE_FORMAT(report_month,'%Y-%m') AS 月份, AVG(amount) AS 利润率 FROM ${T} WHERE level1_subject LIKE '%利润率%' ${deptCond} GROUP BY dept_name_norm, report_month ORDER BY report_month LIMIT 50`,
        type: 'line', label: '业务利润率'
      };
    }

    // 成本/费用
    if (q.includes('成本') || q.includes('费用') || q.includes('运营')) {
      const sub = q.includes('人力') ? "AND level2_subject LIKE '%人力%'" : q.includes('律师') ? "AND level2_subject LIKE '%律师%'" : '';
      const dept = extractDeptMysql(q);
      const deptCond = dept ? `AND dept_name_norm='${dept}'` : '';
      return {
        sql: `SELECT dept_name_norm AS 部门, DATE_FORMAT(report_month,'%Y-%m') AS 月份, SUM(amount) AS 成本 FROM ${T} WHERE level1_subject LIKE '%成本%' AND metric_kind='amount' ${sub} ${deptCond} GROUP BY dept_name_norm, report_month ORDER BY report_month LIMIT 50`,
        type: 'bar', label: '成本/费用 (元)'
      };
    }

    // 趋势
    if (q.includes('趋势') || q.includes('走势') || q.includes('变化')) {
      const dept = extractDeptMysql(q);
      const deptCond = dept ? `AND dept_name_norm='${dept}'` : '';
      const subCond = q.includes('收入') ? "level1_subject LIKE '%含税收入%'" : q.includes('利润') ? "level1_subject LIKE '%利润率%'" : q.includes('成本') ? "level1_subject LIKE '%成本%'" : "level1_subject LIKE '%含税收入%'";
      const agg = q.includes('率') ? 'AVG' : 'SUM';
      return {
        sql: `SELECT DATE_FORMAT(report_month,'%Y-%m') AS 月份, ${agg}(amount) AS 数值 FROM ${T} WHERE ${subCond} AND metric_kind='amount' ${deptCond} GROUP BY report_month ORDER BY report_month LIMIT 50`,
        type: 'line', label: '趋势分析'
      };
    }

    // 人均
    if (q.includes('人均')) {
      const cat = q.includes('创利') || q.includes('利润') ? '人均创利' : '人均创收';
      return {
        sql: `SELECT dept_name_norm AS 部门, DATE_FORMAT(report_month,'%Y-%m') AS 月份, AVG(amount) AS 人均指标 FROM ${T} WHERE level1_subject LIKE '%${cat}%' GROUP BY dept_name_norm, report_month ORDER BY report_month, 人均指标 DESC LIMIT 50`,
        type: 'bar', label: cat
      };
    }

    // 默认：部门KPI概览
    const year = q.includes('2024') ? 2024 : q.includes('2025') ? 2025 : q.includes('2026') ? 2026 : 2025;
    return {
      sql: `SELECT dept_name_norm AS 部门, SUM(revenue) AS 收入, SUM(cost) AS 成本, SUM(gross_profit) AS 毛利, ROUND(AVG(gross_margin)*100,2) AS 毛利率百分比 FROM ${K} WHERE YEAR(report_month)=${year} GROUP BY dept_name_norm ORDER BY 收入 DESC LIMIT 20`,
      type: 'bar', label: `${year}年 部门概览`
    };
  }

  // SQLite mode: original local query engine
  // 收入查询（含税收入）
  if ((q.includes('收入') || q.includes('营收')) && !q.includes('成本') && !q.includes('费用') && !q.includes('利润') && !q.includes('率')) {
    const dept = extractDept(q);
    const monthCond = extractMonth(q);
    const deptCond = dept ? `AND department='${dept}'` : '';
    return {
      sql: `SELECT department, year, month, SUM(value) AS revenue FROM management_reports WHERE category LIKE '%收入%'${deptCond}${monthCond} GROUP BY department, year, month ORDER BY year, month, revenue DESC LIMIT 50`,
      type: 'line', label: '含税收入 (元)'
    };
  }

  // 毛利率
  if (q.includes('毛利率') || (q.includes('毛利') && !q.includes('成本'))) {
    const deptCond = extractDept(q) ? `AND department='${extractDept(q)}'` : '';
    return {
      sql: `SELECT department, year, month, AVG(value) AS margin FROM management_reports WHERE category LIKE '%毛利率%'${deptCond} GROUP BY department, year, month ORDER BY year, month LIMIT 50`,
      type: 'line', label: '毛利率 (%)'
    };
  }

  // 业务利润率
  if (q.includes('利润率') || q.includes('业务利润')) {
    const deptCond = extractDept(q) ? `AND department='${extractDept(q)}'` : '';
    return {
      sql: `SELECT department, year, month, AVG(value) AS profit_rate FROM management_reports WHERE category LIKE '%利润率%'${deptCond} GROUP BY department, year, month ORDER BY year, month LIMIT 50`,
      type: 'line', label: '业务利润率 (%)'
    };
  }

  // 运营成本
  if (q.includes('成本') || q.includes('费用') || q.includes('运营')) {
    const sub = q.includes('人力') ? "AND subcategory LIKE '%人力%'" : q.includes('律师') ? "AND subcategory LIKE '%律师%'" : q.includes('差旅') ? "AND subcategory LIKE '%差旅%'" : '';
    const deptCond = extractDept(q) ? `AND department='${extractDept(q)}'` : '';
    return {
      sql: `SELECT department, year, month, SUM(value) AS cost FROM management_reports WHERE category LIKE '%成本%'${sub}${deptCond} GROUP BY department, year, month ORDER BY year, month LIMIT 50`,
      type: 'bar', label: '成本/费用 (元)'
    };
  }

  // 部门对比
  if ((q.includes('部门') || q.includes('对比') || q.includes('哪个') || q.includes('事业部') || q.includes('战区')) && !q.includes('趋势')) {
    const year = q.includes('2024') ? 2024 : q.includes('2025') ? 2025 : 2025;
    const cat = q.includes('收入') ? '含税收入' : q.includes('利润') ? '业务利润率' : q.includes('成本') ? '运营成本' : q.includes('人均') ? '人均创收' : '含税收入';
    return {
      sql: `SELECT department, SUM(value) AS total FROM management_reports WHERE category LIKE '%${cat}%' AND year=${year} AND month=12 GROUP BY department ORDER BY total DESC LIMIT 20`,
      type: 'bar', label: `${year}年 ${cat}`
    };
  }

  // 回款率
  if (q.includes('回款')) {
    return {
      sql: `SELECT department, year, month, value AS collection_rate FROM management_reports WHERE category LIKE '%回款率%' ORDER BY year, month, department LIMIT 50`,
      type: 'line', label: '回款率 (%)'
    };
  }

  // 人均
  if (q.includes('人均')) {
    const cat = q.includes('创利') || q.includes('利润') ? '人均创利' : '人均创收';
    return {
      sql: `SELECT department, year, month, value AS per_person FROM management_reports WHERE category LIKE '%${cat}%' ORDER BY year, month, value DESC LIMIT 50`,
      type: 'bar', label: cat
    };
  }

  // 趋势
  if (q.includes('趋势') || q.includes('走势') || q.includes('变化')) {
    const cat = q.includes('收入') ? '含税收入' : q.includes('利润') ? '业务利润率' : q.includes('成本') ? '运营成本' : q.includes('毛利') ? '毛利率' : '含税收入';
    const deptCond = extractDept(q) ? `AND department='${extractDept(q)}'` : '';
    const agg = cat.includes('率') ? 'AVG' : 'SUM';
    return {
      sql: `SELECT department, year, month, ${agg}(value) AS val FROM management_reports WHERE category LIKE '%${cat}%'${deptCond} GROUP BY department, year, month ORDER BY year, month LIMIT 50`,
      type: 'line', label: cat
    };
  }

  // 概览
  if (q.includes('概览') || q.includes('汇总') || q.includes('全部') || q.includes('总体')) {
    return {
      sql: `SELECT department, year, SUM(CASE WHEN category LIKE '%收入%' THEN value ELSE 0 END) AS revenue, AVG(CASE WHEN category LIKE '%毛利率%' THEN value END) AS margin, SUM(CASE WHEN category LIKE '%运营成本%' THEN value ELSE 0 END) AS cost, AVG(CASE WHEN category LIKE '%利润率%' THEN value END) AS profit_rate FROM management_reports GROUP BY department, year ORDER BY year, revenue DESC LIMIT 30`,
      type: 'grouped', label: '综合指标'
    };
  }

  // 默认：按部门汇总
  return {
    sql: `SELECT department, year, month, SUM(CASE WHEN category LIKE '%收入%' THEN value ELSE 0 END) AS revenue, AVG(CASE WHEN category LIKE '%利润率%' THEN value END) AS profit_rate, AVG(CASE WHEN category LIKE '%毛利率%' THEN value END) AS margin FROM management_reports GROUP BY department, year, month ORDER BY year DESC, month DESC, revenue DESC LIMIT 30`,
    type: 'bar', label: '部门概览'
  };
}

function extractDept(q) {
  const depts = ['金融事业部', '大湾战区', '解决方案部', '华东战区', '西南战区', '京津冀战区'];
  for (const d of depts) if (q.includes(d)) return d;
  try {
    const result = db.prepare('SELECT DISTINCT department FROM management_reports').all();
    for (const r of result) if (q.includes(r.department)) return r.department;
  } catch(_) {}
  return null;
}

function extractDeptMysql(q) {
  const depts = ['金融事业二部', '金融事业部', '阿里事业部', '京东事业部', '头条事业部', '电商事业部', '出行事业部', '保险事业部', '本地生活事业部', '大湾战区', '解决方案部', '知识产权事业部', '内容平台事业部', '增值业务部', '诉责险业务部', '烨律通', '跃迁'];
  for (const d of depts) if (q.includes(d)) return d;
  return null;
}

function extractMonth(q) {
  const m = q.match(/(\d+)月/);
  if (m) return ` AND month=${m[1]}`;
  if (q.includes('全年') || q.includes('合计') || q.includes('年度')) return '';
  return '';
}

/**
 * 趋势查询预处理器 — 在 LLM 之前拦截多部门月度趋势查询
 * 解决 MiMo/DeepSeek 把"12个月"误解为"12月"、漏掉部门、不按月分组等问题
 * 返回 { sql, type, label, source } 或 null
 */
function detectTrendQuery(question) {
  const q = question;
  const dbType = (process.env.DB_TYPE || 'sqlite').toLowerCase();
  const isMysql = dbType.includes('mysql') || dbType === 'mariadb';
  if (!isMysql) return null;

  // 趋势关键词检测
  const hasTrend = q.includes('趋势') || q.includes('走势') || q.includes('月度') ||
                   q.includes('12个月') || q.includes('各月') || q.includes('每个月') ||
                   q.includes('月变化') || q.includes('按月') || q.includes('逐月');
  if (!hasTrend) return null;

  // 提取所有提及的部门（支持"和""与""、""跟"分隔多部门）
  const allDepts = ['金融事业二部', '金融事业部', '阿里事业部', '京东事业部', '头条事业部',
                    '电商事业部', '出行事业部', '保险事业部', '本地生活事业部', '大湾战区',
                    '解决方案部', '知识产权事业部', '内容平台事业部', '增值业务部',
                    '诉责险业务部', '烨律通', '跃迁'];
  const mentionedDepts = allDepts.filter(d => q.includes(d));

  // 提取年份
  const yearMatch = q.match(/20(2[0-9])/);
  const year = yearMatch ? parseInt(yearMatch[0]) : new Date().getFullYear();

  // 提取指标类型
  let subjectFilter, agg, metricLabel, metricKind;
  if (q.includes('含税收入') || (q.includes('收入') && !q.includes('成本') && !q.includes('利润') && !q.includes('率'))) {
    subjectFilter = "level1_subject LIKE '%含税收入%'";
    agg = 'SUM'; metricLabel = '含税收入'; metricKind = "AND metric_kind='amount'";
  } else if (q.includes('毛利率')) {
    subjectFilter = "level1_subject LIKE '%毛利率%'";
    agg = 'AVG'; metricLabel = '毛利率'; metricKind = '';
  } else if (q.includes('利润率') || q.includes('业务利润')) {
    subjectFilter = "level1_subject LIKE '%利润率%'";
    agg = 'AVG'; metricLabel = '利润率'; metricKind = '';
  } else if (q.includes('成本') || q.includes('费用')) {
    subjectFilter = "level1_subject LIKE '%成本%'";
    agg = 'SUM'; metricLabel = '成本'; metricKind = "AND metric_kind='amount'";
  } else if (q.includes('毛利')) {
    subjectFilter = "level1_subject LIKE '%毛利%'";
    agg = 'SUM'; metricLabel = '毛利'; metricKind = "AND metric_kind='amount'";
  } else {
    subjectFilter = "level1_subject LIKE '%含税收入%'";
    agg = 'SUM'; metricLabel = '含税收入'; metricKind = "AND metric_kind='amount'";
  }

  const T = 'mgmt_dwd_management_report_monthly';
  const deptCond = mentionedDepts.length > 0
    ? `AND dept_name_norm IN (${mentionedDepts.map(d => `'${d}'`).join(',')})`
    : '';

  // 多部门 → 部门+月份双维度分组；单部门/无部门 → 月份分组
  let sql, label;
  if (mentionedDepts.length >= 2) {
    sql = `SELECT dept_name_norm AS 部门, MONTH(report_month) AS 月份, ${agg}(amount) AS ${metricLabel}\nFROM ${T}\nWHERE ${subjectFilter} ${metricKind} AND YEAR(report_month)=${year} ${deptCond}\nGROUP BY dept_name_norm, MONTH(report_month) ORDER BY dept_name_norm, 月份 LIMIT 100`;
    label = `${mentionedDepts.join(' vs ')} ${year}年${metricLabel}月度趋势`;
  } else if (mentionedDepts.length === 1) {
    sql = `SELECT MONTH(report_month) AS 月份, ${agg}(amount) AS ${metricLabel}\nFROM ${T}\nWHERE ${subjectFilter} ${metricKind} AND YEAR(report_month)=${year} AND dept_name_norm='${mentionedDepts[0]}'\nGROUP BY MONTH(report_month) ORDER BY 月份 LIMIT 12`;
    label = `${mentionedDepts[0]} ${year}年${metricLabel}月度趋势`;
  } else {
    sql = `SELECT dept_name_norm AS 部门, MONTH(report_month) AS 月份, ${agg}(amount) AS ${metricLabel}\nFROM ${T}\nWHERE ${subjectFilter} ${metricKind} AND YEAR(report_month)=${year}\nGROUP BY dept_name_norm, MONTH(report_month) ORDER BY dept_name_norm, 月份 LIMIT 200`;
    label = `各部门 ${year}年${metricLabel}月度趋势`;
  }

  return { sql, type: 'line', label, source: 'local-trend' };
}

// ============================================================
// 查询缓存 — 相同问题5分钟内返回缓存结果，提升一致性
// ============================================================
const queryCache = new Map();
const CACHE_TTL = 5 * 60 * 1000; // 5分钟

function getCachedResult(question) {
  const entry = queryCache.get(question);
  if (!entry) return null;
  if (Date.now() - entry.timestamp > CACHE_TTL) {
    queryCache.delete(question);
    return null;
  }
  return entry.result;
}

function setCachedResult(question, result) {
  queryCache.set(question, { result, timestamp: Date.now() });
  // 清理过期缓存
  if (queryCache.size > 50) {
    const now = Date.now();
    for (const [k, v] of queryCache) {
      if (now - v.timestamp > CACHE_TTL) queryCache.delete(k);
    }
  }
}

// ============================================================
// 意图澄清 — 先分析问题完整度，必要时向用户反问补充
// ============================================================
async function clarifyQuestion(question) {
  const localOrchestration = orchestrateQuestion(question);
  const localPlan = localOrchestration.queryPlan;
  const unsupported = checkUnsupportedIndicators(question);
  const localClarification = buildClarificationFromPlan(question, localPlan, { unsupported });
  const clarificationList = [
    ...(localOrchestration.clarification?.clarifications || []),
    ...localClarification.clarifications,
  ].filter((item, index, arr) => item && arr.indexOf(item) === index);
  if (localClarification.needClarify || !LLM_ENABLED) {
    return {
      needClarify: clarificationList.length > 0,
      enrichedQuestion: localClarification.enrichedQuestion,
      clarifications: clarificationList,
      detectedDept: localClarification.detected.departments?.[0] || null,
      detectedYear: localPlan?.time?.year || null,
      detectedMetric: localClarification.detected.metrics?.[0] || null,
      detectedDimension: localClarification.detected.layout || null,
      detected: localClarification.detected,
    };
  }

  const isMysql = (process.env.DB_TYPE || '').toLowerCase().includes('mysql');
  const dbDesc = isMysql
    ? 'MariaDB mgmt_finance，核心表 mgmt_dwd_management_report_monthly（部门+月份+科目+金额）和 mgmt_bi_department_kpi_monthly（部门KPI汇总）'
    : 'SQLite management_reports（部门+年+月+科目+数值）';

  const prompt = `你是一个财务分析系统的意图解析器。用户会提出财务查询需求，你需要判断问题是否足够明确以生成准确的SQL。

注意：用户可能通过多轮对话补充信息。如果用户问题中包含 [历史意图]、[已确认] 和 [当前补充] 标记，说明这是用户在之前意图基础上的补充说明。请将所有信息合并，形成完整的查询意图。已经确认的信息不再重复反问，只针对还缺失的要素进行反问。

数据库: ${dbDesc}

可用部门: 金融事业二部、金融事业部、阿里事业部、京东事业部、头条事业部、电商事业部、出行事业部、保险事业部、本地生活事业部、大湾战区、解决方案部、知识产权事业部、内容平台事业部、增值业务部、诉责险业务部、烨律通、跃迁

常见指标: 含税收入、成本、毛利率、利润率、运营成本、人力成本、人均创收、回款率等

请分析用户问题中以下要素是否明确:
1. 部门: 是否指定了具体部门？如果没指定是否是有意查全部？
2. 时间范围: 是否明确了年份？是否明确了月份范围？
3. 指标: 要查什么数据？（收入/成本/利润率等）
4. 维度: 按什么维度查看？（部门排名/月度趋势/季度对比等）

只输出JSON格式:
{
  "needClarify": true或false,
  "enrichedQuestion": "补充完整后的完整问题（把用户隐含的意图说清楚）",
  "clarifications": [
    "需要确认的问题1（如：您想查哪个年份的数据？）",
    "需要确认的问题2"
  ],
  "detectedDept": "检测到的部门或null",
  "detectedYear": 检测到的年份或null,
  "detectedMetric": "检测到的指标或null",
  "detectedDimension": "检测到的分析维度或null"
}

规则:
- 必须输出 needClarify=true（用户每次提问都需要确认后再执行）
- enrichedQuestion 要把用户意图用完整的一句话表达，方便后续SQL生成。如果收到 [历史意图] + [已确认] + [当前补充] 格式，请将所有信息合并成一句完整的问题描述
- clarifications 最多3条，每条简短一句话。如果通过历史+补充已经明确了某些要素，只针对还缺失的要素反问。例如如果部门和时间已确认，只反问指标和维度
- 如果用户问题非常长（超过200字）或包含过多部门（超过10个）和指标（超过5个），请在 clarifications 中增加一条："检测到问题包含大量信息，建议拆分为多个简单查询，每次查询3-5个部门和2-3个指标，以提高准确性。"
- 不要输出任何JSON以外的内容`;

  const authHeaders = LLM_PROVIDER === 'mimo'
    ? { 'Content-Type': 'application/json', 'api-key': LLM_API_KEY }
    : { 'Content-Type': 'application/json', 'Authorization': `Bearer ${LLM_API_KEY}` };

  const res = await fetch(LLM_ENDPOINT, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({
      model: LLM_MODEL,
      messages: [
        { role: 'system', content: '你是JSON输出器。只输出JSON，不输出解释。' },
        { role: 'user', content: prompt + '\n\n用户问题: ' + question },
      ],
      temperature: 0,
      max_tokens: 2048,
      stream: false,
      reasoning_effort: LLM_ENABLE_THINKING ? 'low' : undefined,
      enable_thinking: LLM_ENABLE_THINKING,
    }),
    signal: AbortSignal.timeout(LLM_JSON_TIMEOUT_MS),
  });

  if (!res.ok) {
    const err = await res.text();
    throw new Error(`意图解析API返回 ${res.status}: ${err.slice(0, 200)}`);
  }

  const data = await res.json();
  let content = data.choices?.[0]?.message?.content || '';
  const reasoningContent = data.choices?.[0]?.message?.reasoning_content || '';

  // MiMo reasoning model: content 为空时从 reasoning_content 提取 JSON
  if (!content && reasoningContent) {
    const jsonMatchInReasoning = reasoningContent.match(/\{[\s\S]*\}/);
    if (jsonMatchInReasoning) content = jsonMatchInReasoning[0];
  }

  // 提取JSON
  let jsonStr = content;
  const jsonMatch = content.match(/\{[\s\S]*\}/);
  if (jsonMatch) jsonStr = jsonMatch[0];

  try {
    const result = JSON.parse(jsonStr);
    return result;
  } catch (e) {
    console.log('意图解析JSON解析失败:', e.message, '| content:', content.slice(0, 200));
    return { needClarify: false };
  }
}

// ============================================================
// 追问建议 — 由 LLM 分析器统一生成（见 llm-analyzer.js 的 followUps 字段）
// 本函数仅作为兜底：当 LLM 分析失败或未返回 followUps 时使用
// ============================================================
function generateFollowUps(question, sql, rows, columns, chartType) {
  // 无数据不生成追问
  if (!rows || rows.length === 0) return [];

  // 基于列名和数据特征的简单兜底建议（仅在 LLM 不可用时使用）
  const followUps = [];
  const deptCol = columns.find(c => /部门|dept_name_norm/i.test(c.key));
  const monthCol = columns.find(c => /月份|month/i.test(c.key));

  if (deptCol && rows.length >= 1) {
    const topName = String(rows[0][deptCol.key] || '').trim();
    if (topName) followUps.push(`查看${topName}各月明细`);
  }
  if (monthCol && rows.length >= 2) {
    followUps.push('与去年同期数据对比');
  }

  return followUps.slice(0, 2);
}

function buildAdjustmentClarifyResponse({
  question,
  enrichedQuestion,
  reason = '',
  clarifications = [],
  diagnostics = null,
  sql = '',
}) {
  const safeClarifications = Array.isArray(clarifications) ? clarifications.filter(Boolean).slice(0, 4) : [];
  if (!safeClarifications.length) {
    safeClarifications.push('这次没有查到可用结果，请补充更明确的月份、指标或维度。');
  }
  return {
    success: true,
    type: 'clarify',
    question,
    enrichedQuestion: enrichedQuestion || question,
    clarifications: safeClarifications,
    detected: diagnostics || {},
    sql,
    reason,
  };
}

function mergeClarificationAnswers(baseQuestion, clarificationAnswers) {
  const cleanBase = String(baseQuestion || '')
    .replace(/\n+\s*用户(?:的)?(?:追问)?(?:补充)?(?:回复|信息)[\s\S]*$/u, '')
    .trim();
  const extras = Array.isArray(clarificationAnswers)
    ? clarificationAnswers
      .filter((item) => item && item.answer && String(item.answer).trim())
      .map((item) => {
        const label = String(item.question || '').trim();
        const answer = String(item.answer || '').trim();
        return label && label !== '补充信息' ? `${label}: ${answer}` : answer;
      })
    : [];
  if (!extras.length) return cleanBase;
  return `${cleanBase}\n补充信息：${extras.join('；')}`;
}

// ============================================================
// 可视化意图解析（parseVizIntent / buildVizInstruction 见 lib/viz.js，已在文件顶部 import）

// API: 查询
// ============================================================
function isTableTransposeRequest(text = '') {
  const q = String(text || '');
  const hasHistoryRef = /上一张|上面|刚才|这个结果|这张表|当前表|刚刚/.test(q);
  const hasTransformVerb = /转置|行列调换|换过来|反了|横过来|竖过来/.test(q);
  return hasHistoryRef && hasTransformVerb;
}

function isExplicitNewQuery(text = '') {
  return looksLikeExplicitQuery(text);
}

function isPureTableTransformRequest(text = '') {
  return isTableTransposeRequest(text) && !isExplicitNewQuery(text);
}

function hasNovelIntentMarkers(text = '') {
  const q = String(text || '');
  return /不是.+而是|横轴|竖轴|行表头|列表头|这样展现|差值也给我|所有客户|全部客户|每个客户|客户名称|然后表的|内容是|对比|同比|环比|季度|Q[1-4]/i.test(q);
}

function isHighConfidenceDeterministicQuestion(text = '', deterministicIntent = null) {
  const q = String(text || '');
  if (!deterministicIntent?.isDeterministic) return false;
  if (deterministicIntent.kind === 'period-compare') return true;
  if (hasNovelIntentMarkers(q)) return false;
  if (q.length > 90) return false;
  if (/，|。|；/.test(q)) return false;
  return ['month-metric-table', 'month-metric-rows', 'monthly-trend', 'metric-summary'].includes(deterministicIntent.kind);
}

function shouldPreferLlmForQuestion(text = '', vizSpec = null, deterministicIntent = null) {
  const q = String(text || '');
  if (!deterministicIntent?.isDeterministic) return false;
  if ([
    'period-compare',
    'period-compare-monthly',
    'customer-monthly-trend',
    'customer-period-total',
    'monthly-trend',
    'month-metric-table',
    'month-metric-rows',
    'metric-summary',
  ].includes(deterministicIntent.kind)) return false;
  if (vizSpec?.rowDim || vizSpec?.colDim || vizSpec?.filter || vizSpec?.measure) return true;
  if (hasNovelIntentMarkers(q)) return true;
  if (/不是.+而是/.test(q)) return true;
  if (/所有客户|全部客户/.test(q) && /横轴|竖轴|客户名称|月份/.test(q)) return true;
  if (deterministicIntent.kind === 'matrix' && q.length > 120) return true;
  return false;
}

function getPreviousTableColumns(previousTable) {
  const cols = Array.isArray(previousTable?.cols) ? previousTable.cols : previousTable?.columns;
  if (!Array.isArray(cols)) return [];
  return cols
    .map((c) => ({ key: c.key || c.k, label: c.label || c.l || c.key || c.k, type: c.type || c.t || 'string' }))
    .filter((c) => c.key);
}

function transposePreviousTable(previousTable) {
  const cols = getPreviousTableColumns(previousTable);
  const rows = Array.isArray(previousTable?.rows) ? previousTable.rows : [];
  if (cols.length < 2 || rows.length < 1) return null;

  const firstCol = cols[0];
  const outputColumns = [
    { key: '指标', label: '指标', type: 'string' },
    ...rows.map((row, index) => {
      const key = row[firstCol.key] ?? `第${index + 1}行`;
      return { key: String(key), label: String(key), type: 'number' };
    }),
  ];
  const outputRows = cols.slice(1).map((col) => {
    const row = { 指标: col.label || col.key };
    rows.forEach((sourceRow, index) => {
      const rowKey = String(sourceRow[firstCol.key] ?? `第${index + 1}行`);
      row[rowKey] = sourceRow[`${col.key}_fmt`] !== undefined ? sourceRow[`${col.key}_fmt`] : sourceRow[col.key];
    });
    return row;
  });

  return {
    success: true,
    type: 'transpose',
    source: 'local-transform',
    reason: 'pure table transform request',
    table_source: previousTable?.fromTable || previousTable?.table_source || 'previous_result',
    sql: '[本地表格转置，无需重新查询数据库]',
    columns: outputColumns,
    rows: outputRows,
    row_count: outputRows.length,
    time_ms: 0,
    chart: { type: 'table', label: '转置后的表格' },
    display: { tableOnly: true, needChart: false },
  };
}

function createAskLogger(question, previousTable) {
  const startedAt = performance.now();
  const requestId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  return (payload = {}, meta = {}) => {
    console.log('[ASK]', JSON.stringify({
      requestId,
      rawQuestion: question,
      actualQuestion: meta.actualQuestion ?? question,
      resolvedQuestion: meta.resolvedQuestion ?? null,
      hasPreviousTable: !!previousTable,
      transposeTriggered: !!meta.transposeTriggered,
      deterministicIntent: meta.deterministicIntent ?? null,
      matchedDepts: meta.matchedDepts ?? [],
      matchedMetrics: meta.matchedMetrics ?? [],
      period: meta.period ?? null,
      chartType: meta.chartType ?? payload?.chart?.type ?? null,
      tableOnly: meta.tableOnly ?? payload?.display?.tableOnly ?? false,
      source: meta.source ?? payload?.source ?? 'unknown',
      rowCount: meta.rowCount ?? payload?.row_count ?? payload?.rows?.length ?? 0,
      timeMs: Math.round(performance.now() - startedAt),
      ...(meta.reason ? { reason: meta.reason } : {}),
    }));
  };
}

function buildConversationEntities(baseEntities, queryPlan, extra = {}) {
  const planSummary = queryPlan ? summarizeQueryPlan(queryPlan) : null;
  return {
    ...(baseEntities || {}),
    ...(queryPlan?.time?.label ? { timeRange: queryPlan.time.label } : {}),
    ...(queryPlan?.scope?.departments?.[0] ? { department: queryPlan.scope.departments[0] } : {}),
    ...(queryPlan?.metrics?.[0] ? { metric: queryPlan.metrics[0] } : {}),
    ...(queryPlan?.metrics?.length ? { metrics: queryPlan.metrics } : {}),
    ...(queryPlan?.display?.chartType ? { chartType: queryPlan.display.chartType } : {}),
    ...(planSummary ? { queryPlanSummary: planSummary } : {}),
    ...extra,
  };
}

app.post('/api/ask', async (req, res) => {
  try {
    let { question, conversationId, clarify, confirmed, enrichedQuestion, previousResult, previousTable, clarificationAnswers } = req.body;
    const requestId = req.body?.requestId || randomUUID();
    const logAsk = createAskLogger(question, previousTable);
    if (!question || question.trim().length === 0 || question.length > 4000) return res.status(400).json({ success: false, error: '问题无效（长度需在 1–4000 字之间）' });

    // ================================================================
    // 意图澄清模式：先分析问题完整度，必要时反问用户
    // ================================================================
    const deterministicAtEntry = detectDeterministicIntent(question);
    let vizSpecAtEntry = { isVizTweak: false };
    try {
      vizSpecAtEntry = parseVizIntent(question);
    } catch (_) { vizSpecAtEntry = { isVizTweak: false }; }
    const preferLlmAtEntry = shouldPreferLlmForQuestion(question, vizSpecAtEntry, deterministicAtEntry);
    const queryPlanAtEntry = buildQueryPlan(question, { vizSpec: vizSpecAtEntry, deterministicIntent: deterministicAtEntry });
    if (clarify && !confirmed && deterministicAtEntry.isDeterministic && isHighConfidenceDeterministicQuestion(question, deterministicAtEntry) && !preferLlmAtEntry) {
      clarify = false;
    }
    if (clarify && !confirmed && previousTable && isPureTableTransformRequest(question)) {
      clarify = false;
    }
    if (clarify && !confirmed && !shouldClarifyFromPlan(queryPlanAtEntry)) {
      clarify = false;
    }

    if (clarify && !confirmed) {
      try {
        const clarification = await clarifyQuestion(question);
        // 无论问题是否明确，都显示确认卡片（用户要求每次发送后都反问确认）
        const clarifications = clarification.clarifications || [];
        // 如果没有反问问题，添加一条默认确认信息
        if (clarifications.length === 0) {
          clarifications.push(`确认执行: ${clarification.enrichedQuestion || question}`);
        }
        // 检测问题复杂度：如果过长或包含过多要素，建议用户简化
        const questionLength = (question || '').length;
        const deptCount = VALID_DEPTS.filter(d => question.includes(d)).length;
        const metricCount = (question.match(/(?:含税收入|销售额|毛利率|净利润率|成本|费用|利润|资产|负债|周转|占比|回款)/g) || []).length;
        if (questionLength > 150 || deptCount > 8 || metricCount > 5) {
          clarifications.push(`⚠️ 检测到问题包含大量信息（${deptCount}个部门，${metricCount}个指标），建议拆分为多个简单查询，每次3-5个部门和2-3个指标，以提高SQL生成准确性。`);
        }

        return res.json({
          success: true,
          type: 'clarify',
          question,
          clarifications,
          enrichedQuestion: clarification.enrichedQuestion || question,
          detected: {
            dept: clarification.detectedDept,
            year: clarification.detectedYear,
            metric: clarification.detectedMetric,
            dimension: clarification.detectedDimension,
          }
        });
      } catch (e) {
        console.log('意图澄清失败:', e.message);
        // 即使 clarify 失败，也返回确认卡片而不是直接执行
        return res.json({
          success: true,
          type: 'clarify',
          question,
          clarifications: ['系统无法自动解析意图，请确认后执行'],
          enrichedQuestion: question,
          detected: {}
        });
      }
    }

    // 用户确认后，使用补充后的完整问题
    let actualQuestion = confirmed && enrichedQuestion ? enrichedQuestion : question;

    if (previousTable && isPureTableTransformRequest(actualQuestion)) {
      const transformed = transposePreviousTable(previousTable);
      if (transformed) {
        logAsk(transformed, {
          actualQuestion,
          resolvedQuestion: actualQuestion,
          transposeTriggered: true,
          deterministicIntent: 'none',
          matchedDepts: [],
          matchedMetrics: [],
          period: null,
          source: 'local-transform',
          reason: 'pure table transform request',
        });
        return res.json(transformed);
      }
    }

    // 追问答案合并：将用户对每个追问的回复注入到查询上下文中
    if (confirmed && clarificationAnswers && Array.isArray(clarificationAnswers) && clarificationAnswers.length > 0) {
      actualQuestion = mergeClarificationAnswers(actualQuestion, clarificationAnswers);
      console.log(`[clarify-followup] merged ${clarificationAnswers.length} clarification answers`);
    }

    // 追问上下文：如果带了上一轮的结果摘要，注入到问题中让 LLM 理解上下文
    if (previousResult) {
      actualQuestion = `[上一轮查询结果: ${previousResult}] 基于上述数据，请回答: ${actualQuestion}`;
    }

    // 查询缓存（仅对无对话上下文的简单查询启用）
    if (!conversationId) {
      const cached = getCachedResult(actualQuestion);
      if (cached) {
        console.log('[缓存命中] 返回缓存结果:', actualQuestion.slice(0, 30));
        logAsk(cached, {
          actualQuestion,
          resolvedQuestion: actualQuestion,
          deterministicIntent: 'cache-hit',
          matchedDepts: [],
          matchedMetrics: [],
          period: null,
          source: cached.source || 'cache',
        });
        return res.json({ ...cached, _cached: true });
      }
    }

    // Resolve conversation context (#29 multi-turn)
    let resolvedQuestion = actualQuestion;
    let entities = null;
    if (conversationId) {
      try {
        await conversationManager.ensureConversation(conversationId);
        const resolved = await conversationManager.resolveContext(actualQuestion, conversationId);
        // Always capture the (possibly context-inherited) question and entities,
        // so every turn persists its metric/time/dept and the next turn can inherit.
        resolvedQuestion = resolved.question;
        entities = resolved.entities;
      } catch (e) {
        console.log('对话上下文解析失败:', e.message);
      }
    }

    // 可视化意图解析（调整图/表展现形式）— 不消耗额外 LLM，纯规则解析
    let vizSpec = { isVizTweak: false };
    try {
      vizSpec = parseVizIntent(actualQuestion);
    } catch (_) { vizSpec = { isVizTweak: false }; }
    if (vizSpec.isVizTweak) {
      const vizNote = buildVizInstruction(vizSpec);
      if (vizNote) resolvedQuestion = resolvedQuestion + '\n' + vizNote;
    }

    let sql, type = 'bar', label = '', source = 'local';
    let sqlWarnings = []; // SQL后校验中的指标不可用警告

    // ================================================================
    // 第一步：确定性查询计划器 → 先处理选表明确的高频复杂问题
    // ================================================================
    const deterministicIntent = detectDeterministicIntent(resolvedQuestion);
    const preferLlm = shouldPreferLlmForQuestion(resolvedQuestion, vizSpec, deterministicIntent);
    const fallbackAnalysisContext = {
      userQuestion: question,
      resolvedQuestion,
      department: resolveSemanticDepartments(resolvedQuestion)[0]?.key || null,
      departments: resolveSemanticDepartments(resolvedQuestion).map((item) => item.key),
      metrics: resolveSemanticMetrics(resolvedQuestion).map((item) => item.key),
      metricDefinitions: [],
      period: parsePeriod(resolvedQuestion)?.label || null,
      current_period: parsePeriod(resolvedQuestion)?.label || null,
      comparison_period: null,
      outputPlan: null,
      repair_history: [],
    };
    const stageLogger = createStageLogger({ requestId, analysisContext: fallbackAnalysisContext });
    const orchestration = await runStageWithTimeout({
      stage: 'planner',
      requestId,
      analysisContext: fallbackAnalysisContext,
      timeoutMs: DEFAULT_TIMEOUT_LIMITS.planner,
      logger: stageLogger,
      fn: async () => orchestrateQuestion(resolvedQuestion, { vizSpec, deterministicIntent, preferLlm }),
    });
    const queryPlan = orchestration?.queryPlan || null;
    const analysisContext = orchestration?.analysisContext || fallbackAnalysisContext;
    const deterministicOwnedKinds = new Set([
      'period-compare',
      'period-compare-monthly',
      'customer-monthly-trend',
      'customer-period-total',
      'monthly-trend',
      'month-metric-table',
      'month-metric-rows',
      'metric-summary',
    ]);
    const forceDeterministic = deterministicOwnedKinds.has(deterministicIntent.kind);

    if (deterministicIntent.isDeterministic && (!preferLlm || forceDeterministic)) {
      console.log(`[确定性计划器] 命中 ${deterministicIntent.kind} (${deterministicIntent.reason})，跳过LLM生成SQL`);
      try {
        const t0 = performance.now();
        const deterministicResult = await computeDeterministicAnalysis(resolvedQuestion, db);
        if (deterministicResult.success) {
          const elapsedDet = Math.round(performance.now() - t0);
          deterministicResult.time_ms = elapsedDet;
          const periodInfo = parsePeriod(resolvedQuestion);

          auditLogger.logQuery({
            userId: req.user?.userId || 'demo',
            question, generatedSql: deterministicResult.sql || '[确定性查询计划器]', executedSql: '',
            rowCount: deterministicResult.row_count || 0,
            executionTimeMs: elapsedDet,
            status: 'success', ip: req.ip, sessionId: conversationId,
            source: deterministicResult.source || 'deterministic-engine',
          });

          const deterministicDisplay = {
            ...(deterministicResult.display || {}),
            ...(queryPlan?.display?.chartType && queryPlan?.display?.chartType !== 'table'
              ? { tableOnly: false, needChart: true }
              : {}),
          };
          const deterministicChartType = queryPlan?.display?.chartType && queryPlan?.display?.chartType !== 'table'
            ? queryPlan.display.chartType
            : (deterministicResult.chart?.type || deterministicResult.type || 'table');
          const chartPlan = queryPlan ? await runStageWithTimeout({
            stage: 'chart_generation',
            requestId,
            analysisContext,
            timeoutMs: DEFAULT_TIMEOUT_LIMITS.chart_generation,
            logger: stageLogger,
            fn: async () => buildChartPlan(queryPlan, {
              columns: deterministicResult.columns || [],
              rows: deterministicResult.rows || [],
              type: deterministicChartType,
              chart: { type: deterministicChartType },
              display: deterministicDisplay,
            }),
          }) : null;

          const responsePayload = {
            ...deterministicResult,
            chart: {
              ...(deterministicResult.chart || {}),
              type: chartPlan?.needChart ? (chartPlan.type || deterministicChartType) : (deterministicResult.chart?.type || 'table'),
            },
            display: chartPlan?.needChart
              ? { ...(deterministicDisplay || {}), tableOnly: false, needChart: true }
              : deterministicDisplay,
            chartPlan,
            resolvedQuestion: resolvedQuestion !== question ? resolvedQuestion : undefined,
            vizSpec: vizSpec.isVizTweak ? vizSpec : undefined,
            queryPlan,
          };
          if ((deterministicResult.row_count || 0) === 0) {
            return res.json(buildAdjustmentClarifyResponse({
              question,
              enrichedQuestion: resolvedQuestion,
              reason: 'deterministic-empty',
              clarifications: [
                `本次确定性查询没有查到结果。系统理解的时间范围是：${periodInfo?.label || '未明确'}。`,
                '请补充明确月份范围，例如“2025-01到2026-03”或“以2026-03为截止的近15个月”。',
                '也可以直接补充要保留的指标或维度，我会基于当前问题重新调整查询。',
              ],
              diagnostics: {
                depts: deterministicIntent.matchedDepts || [],
                metrics: deterministicIntent.matchedMetrics || [],
                period: periodInfo?.label || null,
              },
              sql: deterministicResult.sql || '',
            }));
          }
          if (!conversationId) setCachedResult(question, responsePayload);
          logAsk(responsePayload, {
            actualQuestion,
            resolvedQuestion,
            deterministicIntent: deterministicIntent.kind,
            matchedDepts: deterministicIntent.matchedDepts || [],
            matchedMetrics: deterministicIntent.matchedMetrics || [],
            period: periodInfo?.label || null,
            source: deterministicResult.source || 'deterministic-engine',
          });
          return res.json(responsePayload);
        }
        console.log('[确定性计划器] 计算失败，降级到后续流程:', deterministicResult.error);
      } catch (detErr) {
        console.log('[确定性计划器] 异常，降级到后续流程:', detErr.message);
      }
    } else if (deterministicIntent.isDeterministic && preferLlm && !forceDeterministic) {
      console.log(`[混合路由] ${deterministicIntent.kind} 命中但检测到新结构化需求，优先交给 LLM 生成 SQL`);
    }

    // ================================================================
    // 第二步：检测是否为对比分析意图 → 走报表引擎
    // ================================================================
    if (LLM_ENABLED) {
      try {
        const intent = await parseComparisonIntent(resolvedQuestion);
        if (intent && intent.isComparison && intent.year && intent.month && intent.mode) {
          const iYear = intent.year;
          const iMonth = Math.min(Math.max(intent.month, 1), 12);
          const iMode = intent.mode;

          const period = getPeriodRange(iYear, iMonth, iMode);
          const cats = db.prepare('SELECT DISTINCT category FROM management_reports ORDER BY id').all().map(r => r.category);
          const uniqueCats = [...new Set(cats)];

          const curSqlWhere = buildPeriodSql(period.cur.year, period.cur.months);
          const compSqlWhere = buildPeriodSql(period.comp.year, period.comp.months);

          const results = [];
          const subFilter = (intent.sub || '').toLowerCase();

          for (const cat of uniqueCats) {
            if (subFilter && !cat.includes(subFilter)) continue;

            const agg = aggFunc(cat);
            const curRow = db.prepare(`SELECT ${agg}(value) as val FROM management_reports WHERE category = ? AND ${curSqlWhere}`).get(cat);
            const compRow = db.prepare(`SELECT ${agg}(value) as val FROM management_reports WHERE category = ? AND ${compSqlWhere}`).get(cat);
            const curVal = curRow?.val || 0;
            const compVal = compRow?.val || 0;
            const diff = curVal - compVal;
            const pct = compVal !== 0 ? (diff / Math.abs(compVal)) * 100 : 0;
            results.push({ category: cat, current: curVal, compare: compVal, diff, change_rate: parseFloat(pct.toFixed(2)), isRatio: isRatioCategory(cat) });
          }

          // Enhanced audit logging (#32)
          auditLogger.logQuery({
            userId: req.user?.userId || 'demo',
            question, generatedSql: '', executedSql: '',
            rowCount: results.length, executionTimeMs: 0,
            status: 'success', ip: req.ip, sessionId: conversationId,
          });

          // Save to conversation (#29)
          if (conversationId) {
            try {
              await conversationManager.addMessage(conversationId, {
                role: 'user', content: question, entities
              });
              await conversationManager.addMessage(conversationId, {
                role: 'assistant', content: `生成${period.label}对比分析报表`, resultSummary: `${results.length}个科目`, entities
              });
            } catch (convErr) {
              console.log('[对话持久化失败，已忽略]', convErr.message);
            }
          }

          return res.json({
            success: true,
            type: 'report',
            question,
            report: {
              year: iYear, month: iMonth, mode: iMode,
              mode_label: period.label,
              cur_period: `${period.cur.year}年${period.cur.months.length === 1 ? period.cur.months[0] + '月' : (period.cur.months.length === 3 ? `Q${Math.ceil(period.cur.months[2]/3)}` : '全年')}`,
              comp_period: `${period.comp.year}年${period.comp.months.length === 1 ? period.comp.months[0] + '月' : (period.comp.months.length === 3 ? `Q${Math.ceil(period.comp.months[2]/3)}` : '全年')}`,
              rows: results,
              sub: intent.sub || ''
            },
            source: 'deepseek+report'
          });
        }
      } catch (intentErr) {
        console.log('意图解析异常（回退到SQL模式）:', intentErr.message);
      }
    }

    // ================================================================
    // 第2.5步：矩阵查询兜底 → 走确定性计算（不走 LLM，避免超时/翻倍）
    // ================================================================
    const matrixDetection = detectMatrixIntent(resolvedQuestion);
    if (matrixDetection.isMatrix) {
      console.log(`[矩阵引擎] 检测到矩阵意图(confidence=${matrixDetection.confidence}, reason=${matrixDetection.reason})，走确定性计算`);
      try {
        const t0 = performance.now();
        const matrixResult = await computeAnalysisMatrix(resolvedQuestion, db);
        if (matrixResult.success) {
          console.log(`[矩阵引擎] 确定性计算完成, ${matrixResult.row_count}行×${(matrixResult.columns?.length||0)}列, ${(performance.now()-t0).toFixed(0)}ms`);

          // 审计日志
          auditLogger.logQuery({
            userId: req.user?.userId || 'demo',
            question, generatedSql: '[矩阵确定性计算]', executedSql: '',
            rowCount: matrixResult.row_count || 0,
            executionTimeMs: Math.round(performance.now() - t0),
            status: 'success', ip: req.ip, sessionId: conversationId,
            source: 'matrix-engine',
          });

          return res.json({
            ...matrixResult,
            resolvedQuestion: resolvedQuestion !== question ? resolvedQuestion : undefined,
            vizSpec: vizSpec.isVizTweak ? vizSpec : undefined,
            queryPlan,
          });
        } else {
          console.log('[矩阵引擎] 确定性计算失败:', matrixResult.error);
          // 不阻断流程，降级到 LLM 尝试
        }
      } catch (matrixErr) {
        console.log('[矩阵引擎] 异常，降级到LLM:', matrixErr.message);
      }
    }

    // ================================================================
    // 第三步：非对比/非矩阵意图 → 走 LLM 生成 SQL
    // ================================================================
    let llmSql = null; // LLM 视角的“代号 SQL”，供后续分析接口使用（不暴露真实字段名）
    if (LLM_ENABLED) {
      try {
        const llmGenerationResult = await generateSqlWithRetries({
          requestId,
          question: resolvedQuestion,
          analysisContext,
          queryPlan,
          logger: stageLogger,
          maxRetries: 2,
        });
        sql = llmGenerationResult.sql;
        // 脱敏还原：LLM 生成的是“代号 SQL”，服务端还原为真实字段名后再校验/执行
        llmSql = sql;
        sql = restoreSql(sql);
        // SQL 后校验与自动修正（修正常见 LLM 错误：部门名幻觉、趋势缺 GROUP BY 等）
        const fixResult = postValidateAndFixSql(sql, resolvedQuestion);
        sql = fixResult.sql;
        sqlWarnings = fixResult.warnings || [];
        // 同时检查原始用户问题中是否包含数据库不支持的指标（LLM可能自动忽略但未告知用户）
        const originalUnsupported = checkUnsupportedIndicators(question);
        if (originalUnsupported.length > 0) {
          // 去重：如果 postValidateAndFixSql 已经返回了相同的警告，不再重复添加
          const existingMsgs = sqlWarnings.join('');
          const newMsg = `您要求的以下指标在当前数据库中无法计算：${originalUnsupported.join('、')}。系统已为您生成其他可查询指标。`;
          if (!existingMsgs.includes('无法计算')) {
            sqlWarnings.push(newMsg);
          }
        }
        source = 'deepseek';
        const q = resolvedQuestion.toLowerCase();
        if (q.includes('趋势') || q.includes('走势')) type = 'line';
        else if (q.includes('排名') || q.includes('对比')) type = 'bar';
        else if (q.includes('概览') || q.includes('综合')) type = 'grouped';
        label = resolvedQuestion.slice(0, 20);
        // 可视化意图覆盖图表类型（table 仅作为前端提示，不强制改变底层 type）
        if (vizSpec.isVizTweak && vizSpec.chartType && vizSpec.chartType !== 'table') {
          type = vizSpec.chartType;
        }
      } catch (llmErr) {
        console.log('LLM 调用失败:', llmErr.message);
        if (isTechnicalStageError(llmErr)) {
          return res.status(503).json(buildTechnicalErrorPayload({
            requestId,
            stageError: llmErr,
            analysisContext,
            sql: '',
          }));
        }
        // 判断是否为问题过于复杂导致的失败
        const isTooComplex = resolvedQuestion.length > 150 || 
          (resolvedQuestion.match(/，|。/g) || []).length > 10 ||
          llmErr.message.includes('未返回有效的 SELECT');
        const guidance = buildComplexQueryGuidance(question, llmErr.message);
        if (shouldClarifyFromPlan(queryPlan) && isTooComplex) {
          return res.json(buildAdjustmentClarifyResponse({
            question,
            enrichedQuestion: resolvedQuestion,
            reason: 'llm-sql-failed',
            clarifications: [
              '当前问题仍有业务条件缺失或存在真实歧义，请先补充后我再继续执行。',
              guidance.simplified ? `也可以直接改成这个更稳的问法：${guidance.simplified}` : '请补充缺失的业务条件后继续。',
            ],
            diagnostics: guidance,
            sql: '',
          }));
        }
        return res.status(503).json(buildTechnicalErrorPayload({
          requestId,
          stageError: new StageError({
            code: 'LLM_SQL_GENERATION_ERROR',
            stage: 'llm_sql_generation',
            requestId,
            analysisContext,
            message: llmErr.message,
          }),
          analysisContext,
          sql: '',
        }));
      }
    }

    if (!sql) {
      return res.status(503).json(buildTechnicalErrorPayload({
        requestId,
        stageError: new StageError({
          code: 'LLM_SQL_GENERATION_ERROR',
          stage: 'llm_sql_generation',
          requestId,
          analysisContext,
          message: LLM_ENABLED ? 'LLM 未返回可执行 SQL' : '当前没有可用的大模型配置',
        }),
        analysisContext,
        sql: '',
      }));
    }

    const safeSql = validateSql(sql);
    const start = performance.now();
    let rows = [];
    let executedSql = safeSql;
    const executionResult = await executeQueryWithRepair({
      db,
      sql: safeSql,
      question: resolvedQuestion,
      analysisContext,
      validateSql,
      requestId,
      logger: stageLogger,
      timeoutMs: DEFAULT_TIMEOUT_LIMITS.database_query,
      runQuery: async ({ sql: retrySql, retryCount }) => runStageWithTimeout({
        stage: 'database_query',
        requestId,
        analysisContext,
        timeoutMs: DEFAULT_TIMEOUT_LIMITS.database_query,
        retryCount,
        logger: stageLogger,
        fn: async () => Promise.resolve(db.prepare(retrySql).all()),
      }),
      optimizeSql: async ({ sql: currentSql, repairHistory }) => {
        const compactPrompt = buildCompactSqlPrompt({
          question: resolvedQuestion,
          analysisContext,
          queryPlan,
          repairHistory,
          mode: 'database-timeout-rewrite',
        });
        const rewrittenSql = await callDeepSeek(resolvedQuestion, {
          compactPrompt,
          userPrompt: '请把查询重写为更轻量的长表 SQL，避免复杂 CASE WHEN 透视，并只返回一条 SELECT。',
          timeoutMs: DEFAULT_TIMEOUT_LIMITS.llm_sql_generation,
          maxTokens: Math.min(LLM_SQL_MAX_TOKENS, 1800),
        });
        return postValidateAndFixSql(restoreSql(rewrittenSql), resolvedQuestion).sql;
      },
      regenerateSql: async ({ prompt }) => {
        let regeneratedSql = await callDeepSeek(prompt, {
          timeoutMs: DEFAULT_TIMEOUT_LIMITS.llm_sql_generation,
        });
        llmSql = regeneratedSql;
        regeneratedSql = restoreSql(regeneratedSql);
        const fixResult = postValidateAndFixSql(regeneratedSql, resolvedQuestion);
        for (const warning of (fixResult.warnings || [])) {
          if (!sqlWarnings.includes(warning)) sqlWarnings.push(warning);
        }
        return fixResult.sql;
      },
    });
    if (!executionResult.success) {
      return res.status(503).json(buildTechnicalErrorPayload({
        requestId,
        stageError: new StageError({
          code: executionResult.classification?.type === 'timeout' ? 'DATABASE_QUERY_TIMEOUT' : 'DATABASE_QUERY_ERROR',
          stage: 'database_query',
          requestId,
          analysisContext,
          message: executionResult.error?.message || executionResult.classification?.reason || 'database query failed',
        }),
        analysisContext,
        sql: executionResult.sql || safeSql,
        retries: executionResult.repairHistory || [],
      }));
    }
    rows = executionResult.rows || [];
    executedSql = executionResult.sql || safeSql;
    if ((executionResult.repairHistory || []).length > 0) {
      source = source === 'local' ? 'local+repair' : `${source}+repair`;
    }
    const elapsed = Math.round(performance.now() - start);
    const transformedResult = await runStageWithTimeout({
      stage: 'result_transform',
      requestId,
      analysisContext,
      timeoutMs: DEFAULT_TIMEOUT_LIMITS.result_transform,
      logger: stageLogger,
      fn: async () => transformLongMetricRows(rows, analysisContext),
    });
    if (transformedResult?.rows?.length) {
      rows = transformedResult.rows;
    }
    const cols = transformedResult?.columns?.length
      ? transformedResult.columns
      : rows.length > 0 ? Object.keys(rows[0]).map(k => ({ key: k, label: colLabel(k) })) : [];

    if (rows.length === 0) {
      return res.json(buildAdjustmentClarifyResponse({
        question,
        enrichedQuestion: resolvedQuestion,
        reason: 'sql-empty-result',
        clarifications: [
          'SQL 已执行，但这次没有查到数据。',
          '请确认月份范围是不是你想要的，比如“2025-01到2026-03”或“以2026-03为截止的近15个月”。',
          '也可以补充是要“月度明细”还是“这几个月合计”，我会据此继续改 SQL。',
        ],
        sql: executedSql,
      }));
    }

    const queryValidation = queryPlan
      ? validateQueryResultAgainstPlan(queryPlan, {
          success: true,
          columns: cols,
          rows,
          chart: { type, label },
          display: {
            needChart: vizSpec?.chartType === 'table' ? false : undefined,
          },
        })
      : { ok: true, errors: [], warnings: [] };
    if (!queryValidation.ok) {
      return res.status(503).json(buildTechnicalErrorPayload({
        requestId,
        stageError: new StageError({
          code: 'RESULT_TRANSFORM_ERROR',
          stage: 'result_transform',
          requestId,
          analysisContext,
          message: queryValidation.errors.join('; '),
        }),
        analysisContext,
        sql: executedSql,
      }));
    }

    // Enhanced audit logging (#32)
    auditLogger.logQuery({
      userId: req.user?.userId || 'demo',
      question, generatedSql: sql, executedSql,
      rowCount: rows.length, executionTimeMs: elapsed,
      status: 'success', ip: req.ip, sessionId: conversationId,
    });

    // Save to conversation (#29) — 独立 try/catch，持久化失败不影响查询结果返回
    if (conversationId) {
      try {
        conversationManager.addMessage(conversationId, {
          role: 'user', content: question, entities
        });
        conversationManager.addMessage(conversationId, {
          role: 'assistant', content: `${rows.length}条记录 · ${elapsed}ms`, sql: executedSql,
          resultSummary: `${rows.length}条记录`, entities
        });
      } catch (convErr) {
        console.log('[对话持久化失败，已忽略]', convErr.message);
      }
    }

    // LLM trend analysis (#28) — non-blocking, runs in background
    let analysis = null;
    if (LLM_ENABLED && rows.length > 0) {
      try {
        // 脱敏：把真实结果中的敏感实体值替换为 token，避免真实数据流向 LLM；
        // 同时把 LLM 视角的 SQL 还原为代号版（llmSql），不暴露真实字段名。
        const { desensitizedRows, tokenMap } = desensitizeRows(rows, cols);
        analysis = await llmAnalyzer.analyzeResults({
          question: resolvedQuestion,
          sql: llmSql,
          rows: desensitizedRows,
          columns: cols,
          chartType: type,
        });
        // 还原：把 LLM 解读结果里的 token 改回真实值，供前端展示
        if (analysis) restoreAnalysisTokens(analysis, tokenMap);
      } catch (e) {
        console.log('LLM 分析失败:', e.message);
      }
    }

    // Extract table name from SQL for data source traceability
    const fromMatch = executedSql.match(/FROM\s+(\w+)/i);
    const tableSource = fromMatch ? fromMatch[1] : 'unknown';

    // 生成追问建议 — 优先使用 LLM 分析返回的 followUps，兜底使用本地规则
    let followUps = [];
    if (analysis && Array.isArray(analysis.followUps) && analysis.followUps.length > 0) {
      followUps = analysis.followUps.slice(0, 3);
    } else {
      try {
        followUps = generateFollowUps(resolvedQuestion, executedSql, rows, cols, type);
      } catch(_) {}
    }

    const chartPlan = queryPlan ? await runStageWithTimeout({
      stage: 'chart_generation',
      requestId,
      analysisContext,
      timeoutMs: DEFAULT_TIMEOUT_LIMITS.chart_generation,
      logger: stageLogger,
      fn: async () => buildChartPlan(queryPlan, {
        columns: cols,
        rows,
        chart: { type, label },
        display: {
          needChart: !(queryPlan.display?.tableOnly),
        },
      }),
    }) : null;
    if (chartPlan?.type === 'table' || chartPlan?.needChart === false) {
      type = 'table';
    }

    const responsePayload = {
      success: true, question, sql: executedSql, columns: cols, rows,
      row_count: rows.length, time_ms: elapsed,
      chart: { type, label }, source,
      table_source: tableSource,
      analysis, // #28 LLM trend analysis result
      followUps, // 追问建议
      warnings: sqlWarnings, // SQL后校验中的指标不可用警告
      repair_history: executionResult.repairHistory || [],
      display: {
        tableOnly: queryPlan?.display?.tableOnly ?? type === 'table',
        needChart: chartPlan?.needChart ?? (type !== 'table'),
      },
      chartPlan,
      queryPlan,
      resolvedQuestion: resolvedQuestion !== question ? resolvedQuestion : undefined,
      vizSpec: vizSpec.isVizTweak ? vizSpec : undefined, // #viz 可视化调整意图
    };

    // 缓存结果（仅对无对话上下文的简单查询）
    if (!conversationId) {
      setCachedResult(question, responsePayload);
    }

    logAsk(responsePayload, {
      actualQuestion,
      resolvedQuestion,
      deterministicIntent: deterministicIntent.isDeterministic ? deterministicIntent.kind : 'llm',
      matchedDepts: deterministicIntent.matchedDepts || [],
      matchedMetrics: deterministicIntent.matchedMetrics || [],
      period: deterministicIntent.isDeterministic ? (parsePeriod(resolvedQuestion)?.label || null) : null,
      source,
    });
    res.json(responsePayload);
  } catch (e) {
    if (isTechnicalStageError(e)) {
      return res.status(503).json(buildTechnicalErrorPayload({
        requestId: e.requestId || null,
        stageError: e,
        analysisContext: e.analysisContext || null,
        sql: '',
      }));
    }
    const st = e.status || 500;
    // Enhanced audit logging for failures (#32)
    auditLogger.logQuery({
      userId: req.user?.userId || 'demo',
      question: req.body?.question || '', generatedSql: '',
      rowCount: 0, status: 'error',
      errorMessage: e.message || String(e), ip: req.ip,
    });
    res.status(st).json({ success: false, error: e.message || '内部错误' });
  }
});

// ============================================================
// Report API — 对比分析报表
// ============================================================
function isRatioCategory(cat) {
  return /率|占比|比/.test(cat);
}

function aggFunc(cat) {
  return isRatioCategory(cat) ? 'AVG' : 'SUM';
}

function getPeriodRange(year, month, mode) {
  const currentQuarter = Math.ceil(month / 3);
  switch (mode) {
    case 'mom':
      return {
        cur: { year, months: [month] },
        comp: { year: month === 1 ? year - 1 : year, months: [month === 1 ? 12 : month - 1] },
        label: '月环比'
      };
    case 'yoy_month':
      return {
        cur: { year, months: [month] },
        comp: { year: year - 1, months: [month] },
        label: '月同比'
      };
    case 'qoq': {
      const prevQ = currentQuarter === 1 ? 4 : currentQuarter - 1;
      const prevYear = currentQuarter === 1 ? year - 1 : year;
      return {
        cur: { year, months: [(currentQuarter - 1) * 3 + 1, (currentQuarter - 1) * 3 + 2, currentQuarter * 3] },
        comp: { year: prevYear, months: [(prevQ - 1) * 3 + 1, (prevQ - 1) * 3 + 2, prevQ * 3] },
        label: '季环比'
      };
    }
    case 'qoy':
      return {
        cur: { year, months: [(currentQuarter - 1) * 3 + 1, (currentQuarter - 1) * 3 + 2, currentQuarter * 3] },
        comp: { year: year - 1, months: [(currentQuarter - 1) * 3 + 1, (currentQuarter - 1) * 3 + 2, currentQuarter * 3] },
        label: '季同比'
      };
    case 'yoy':
      return {
        cur: { year, months: [1,2,3,4,5,6,7,8,9,10,11,12] },
        comp: { year: year - 1, months: [1,2,3,4,5,6,7,8,9,10,11,12] },
        label: '年同比'
      };
    case 'yoy_cum': {
      const cumMonths = Array.from({length: month}, (_, i) => i + 1);
      return {
        cur: { year, months: cumMonths },
        comp: { year: year - 1, months: cumMonths },
        label: '年累计同比'
      };
    }
    default:
      return { cur: { year, months: [month] }, comp: { year: year - 1, months: [month] }, label: '月同比' };
  }
}

function buildPeriodSql(year, months) {
  if (months.length === 1) {
    return `year=${year} AND month=${months[0]}`;
  } else if (months.length === 12) {
    return `year=${year}`;
  } else {
    return `year=${year} AND month IN (${months.join(',')})`;
  }
}

app.post('/api/report', async (req, res) => {
  try {
    const { year, month, mode } = req.body;
    if (!year || !month || !mode) {
      return res.status(400).json({ success: false, error: '缺少参数: year, month, mode' });
    }

    const period = getPeriodRange(year, month, mode);
    const cats = db.prepare(`SELECT DISTINCT category FROM management_reports ORDER BY id`).all().map(r => r.category);
    const uniqueCats = [...new Set(cats)];

    const curSqlWhere = buildPeriodSql(period.cur.year, period.cur.months);
    const compSqlWhere = buildPeriodSql(period.comp.year, period.comp.months);

    const results = [];

    for (const cat of uniqueCats) {
      const agg = aggFunc(cat);
      const curRow = db.prepare(`SELECT ${agg}(value) as val FROM management_reports WHERE category = ? AND ${curSqlWhere}`).get(cat);
      const compRow = db.prepare(`SELECT ${agg}(value) as val FROM management_reports WHERE category = ? AND ${compSqlWhere}`).get(cat);

      const curVal = curRow?.val || 0;
      const compVal = compRow?.val || 0;
      const diff = curVal - compVal;
      const pct = compVal !== 0 ? (diff / Math.abs(compVal)) * 100 : 0;

      results.push({
        category: cat,
        current: curVal,
        compare: compVal,
        diff,
        change_rate: parseFloat(pct.toFixed(2)),
        isRatio: isRatioCategory(cat)
      });
    }

    res.json({
      success: true,
      year,
      month,
      mode,
      mode_label: period.label,
      cur_period: `${period.cur.year}年${period.cur.months.length === 1 ? period.cur.months[0] + '月' : (period.cur.months.length === 3 ? `Q${Math.ceil(period.cur.months[2]/3)}` : '全年')}`,
      comp_period: `${period.comp.year}年${period.comp.months.length === 1 ? period.comp.months[0] + '月' : (period.comp.months.length === 3 ? `Q${Math.ceil(period.comp.months[2]/3)}` : '全年')}`,
      rows: results
    });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message || '报表生成失败' });
  }
});

app.get('/api/report-meta', async (_, res) => {
  try {
    const years = db.prepare('SELECT DISTINCT year FROM management_reports ORDER BY year').all().map(r => r.year);
    const months = db.prepare('SELECT DISTINCT month FROM management_reports ORDER BY month').all().map(r => r.month);
    const cats = db.prepare('SELECT DISTINCT category FROM management_reports ORDER BY id').all().map(r => r.category);
    res.json({ years, months, categories: [...new Set(cats)] });
  } catch (e) {
    res.json({ years: [2025, 2026], months: [1,2,3,4,5,6,7,8,9,10,11,12], categories: [] });
  }
});

// ============================================================
// 其他 API
// ============================================================
app.get('/api/history', async (_, res) => {
  try {
    const rows = await db.prepare("SELECT id, question, row_count, execution_time_ms AS time_ms, status, created_at FROM audit_logs WHERE status='success' ORDER BY id DESC LIMIT 50").all();
    res.json({ count: rows?.length || 0, rows: rows || [] });
  } catch (e) { res.json({ count: 0, rows: [] }); }
});

app.get('/api/audit', async (_, res) => {
  try {
    const rows = await db.prepare('SELECT id, user_id, question, row_count, execution_time_ms, status, created_at FROM audit_logs ORDER BY id DESC LIMIT 20').all();
    res.json({ count: rows?.length || 0, rows: rows || [] });
  } catch (e) { res.json({ count: 0, rows: [] }); }
});

app.post('/api/clear', async (_, res) => {
  try {
    db.prepare('DELETE FROM management_reports').run();
    res.json({ success: true, message: '管理报表数据已清空' });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ============================================================
// #29 Conversation Management API
// ============================================================
app.get('/api/conversations', async (req, res) => {
  try {
    const userId = req.user?.userId || 'demo';
    const convos = conversationManager.listConversations(userId);
    res.json({ success: true, conversations: convos });
  } catch (e) { res.json({ success: true, conversations: [] }); }
});

app.post('/api/conversations', async (req, res) => {
  try {
    const userId = req.user?.userId || 'demo';
    const { title } = req.body;
    const id = conversationManager.createConversation(userId, title || '新对话');
    res.json({ success: true, id });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/conversations/:id', async (req, res) => {
  try {
    const conv = conversationManager.getConversation(req.params.id);
    if (!conv) return res.status(404).json({ error: '对话不存在' });
    res.json({ success: true, conversation: conv });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.delete('/api/conversations/:id', async (req, res) => {
  try {
    conversationManager.deleteConversation(req.params.id);
    res.json({ success: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.patch('/api/conversations/:id', async (req, res) => {
  try {
    const { title, pinned } = req.body;
    if (title !== undefined) conversationManager.renameConversation(req.params.id, title);
    if (pinned !== undefined) conversationManager.pinConversation(req.params.id, pinned);
    res.json({ success: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/conversations/:id/share', async (req, res) => {
  try {
    const { expiryDays } = req.body;
    const token = conversationManager.shareConversation(req.params.id, expiryDays || 7);
    res.json({ success: true, token, url: `/shared/${token}` });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/shared/:token', async (req, res) => {
  try {
    const conv = conversationManager.getSharedConversation(req.params.token);
    if (!conv) return res.status(404).json({ error: '分享链接已过期' });
    res.json({ success: true, conversation: conv });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/conversations/search/:keyword', async (req, res) => {
  try {
    const userId = req.user?.userId || 'demo';
    const results = conversationManager.searchConversations(userId, req.params.keyword);
    res.json({ success: true, conversations: results });
  } catch (e) { res.json({ success: true, conversations: [] }); }
});

// ============================================================
// #33 Authentication API (RBAC)
// ============================================================
app.post('/api/auth/login', async (req, res) => {
  try {
    const { username, password } = req.body;
    if (!username || !password) return res.status(400).json({ error: '请输入用户名和密码' });

    const result = authManager.trackLoginAttempts(req.ip);
    if (result.locked) {
      return res.status(423).json({ error: `登录失败次数过多，请 ${result.lockedUntil} 后重试` });
    }

    const user = authManager.authenticate(username, password);
    if (!user) {
      authManager.logLoginAttempt(req.ip, username, false);
      return res.status(401).json({ error: '用户名或密码错误' });
    }

    authManager.logLoginAttempt(req.ip, username, true);
    const token = authManager.createSession(user);
    auditLogger.logAuth({ userId: user.id, action: 'login', success: true, ip: req.ip });
    res.json({ success: true, token, user: { id: user.id, username: user.username, role: user.role, departments: user.departments } });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/auth/logout', async (req, res) => {
  const token = req.headers.authorization?.replace('Bearer ', '');
  if (token) authManager.destroySession(token);
  res.json({ success: true });
});

app.get('/api/auth/me', async (req, res) => {
  const token = req.headers.authorization?.replace('Bearer ', '');
  if (!token) return res.json({ user: null });
  const session = authManager.isSessionValid(token);
  if (!session) return res.json({ user: null });
  res.json({ user: session });
});

// ============================================================
// #34 Budget Execution API
// ============================================================
app.get('/api/budget', async (req, res) => {
  try {
    const { year, department, status } = req.query;
    let sql = 'SELECT * FROM budget_executions WHERE 1=1';
    const params = [];
    if (year) { sql += ' AND year = ?'; params.push(parseInt(year)); }
    if (department) { sql += ' AND department = ?'; params.push(department); }
    if (status) { sql += ' AND status = ?'; params.push(status); }
    sql += ' ORDER BY year DESC, month DESC, department LIMIT 500';

    const rows = db.prepare(sql).all(...params);
    res.json({ success: true, rows, count: rows.length });
  } catch (e) { res.json({ success: true, rows: [], count: 0 }); }
});

app.get('/api/budget/summary', async (req, res) => {
  try {
    const { year } = req.query;
    const yr = parseInt(year) || 2025;
    const rows = db.prepare(`
      SELECT department, category,
        SUM(budget_amount) as budget, SUM(actual_amount) as actual,
        SUM(variance) as variance,
        AVG(variance_rate) as avg_variance_rate,
        CASE WHEN AVG(ABS(variance_rate)) < 5 THEN 'green'
             WHEN AVG(ABS(variance_rate)) < 15 THEN 'yellow'
             ELSE 'red' END as overall_status
      FROM budget_executions WHERE year = ?
      GROUP BY department, category
      ORDER BY department, category LIMIT 200
    `).all(yr);
    res.json({ success: true, rows, count: rows.length });
  } catch (e) { res.json({ success: true, rows: [], count: 0 }); }
});

// ============================================================
// #34 Account Balances API
// ============================================================
app.get('/api/account-balances', async (req, res) => {
  try {
    const { companyId, year, period, accountType } = req.query;
    let sql = 'SELECT ab.*, c.name as company_name FROM account_balances ab LEFT JOIN companies c ON ab.company_id = c.id WHERE 1=1';
    const params = [];
    if (companyId) { sql += ' AND ab.company_id = ?'; params.push(parseInt(companyId)); }
    if (year) { sql += ' AND ab.year = ?'; params.push(parseInt(year)); }
    if (period) { sql += ' AND ab.period = ?'; params.push(period); }
    if (accountType) { sql += ' AND ab.account_type = ?'; params.push(accountType); }
    sql += ' ORDER BY ab.year DESC, ab.period, ab.account_code LIMIT 500';

    const rows = db.prepare(sql).all(...params);
    res.json({ success: true, rows, count: rows.length });
  } catch (e) { res.json({ success: true, rows: [], count: 0 }); }
});

// ============================================================
// #32 Audit Stats API
// ============================================================
app.get('/api/audit/stats', async (req, res) => {
  try {
    const stats = auditLogger.getStats({});
    const alerts = auditLogger.checkAlerts();
    res.json({ success: true, stats, alerts });
  } catch (e) { res.json({ success: true, stats: {}, alerts: [] }); }
});

// ============================================================
// 财务比率 API (P0 — Financial Ratios Engine)
// ============================================================
app.get('/api/ratios', async (req, res) => {
  try {
    const { companyId, period, year } = req.query;
    if (!period || !year) {
      return res.json({ success: true, ratios: [], definitions: ratioEngine.listRatios() });
    }

    if (companyId) {
      const ratios = ratioEngine.computeAll(parseInt(companyId), period, parseInt(year));
      res.json({ success: true, ratios, definitions: ratioEngine.listRatios() });
    } else {
      const all = ratioEngine.computeAllCompanies(period, parseInt(year));
      res.json({ success: true, companies: all, definitions: ratioEngine.listRatios() });
    }
  } catch (e) {
    res.json({ success: true, ratios: [], error: e.message });
  }
});

app.get('/api/ratios/definitions', async (_, res) => {
  res.json({ success: true, definitions: ratioEngine.listRatios() });
});

// ============================================================
// 智能异常检测 API (P1 — Anomaly Detection)
// ============================================================
app.get('/api/anomalies', async (req, res) => {
  try {
    const { period, year, limit } = req.query;
    const anomalies = detectAnomalies(db, {
      period, year: year ? parseInt(year) : undefined,
      limit: limit ? parseInt(limit) : 10,
    });
    res.json({ success: true, anomalies, count: anomalies.length });
  } catch (e) {
    res.json({ success: true, anomalies: [], count: 0, error: e.message });
  }
});

// ============================================================
// 预算偏差分析 API (P0 — Budget Variance)
// ============================================================
app.get('/api/budget/variance', async (req, res) => {
  try {
    const { year, department, status } = req.query;
    const yr = parseInt(year) || 2025;

    let sql = `
      SELECT department, category, subcategory,
        SUM(budget_amount) AS budget, SUM(actual_amount) AS actual,
        SUM(variance) AS variance,
        ROUND(AVG(variance_rate), 2) AS avg_variance_rate,
        CASE WHEN AVG(ABS(variance_rate)) < 5 THEN 'green'
             WHEN AVG(ABS(variance_rate)) < 15 THEN 'yellow'
             ELSE 'red' END AS overall_status
      FROM budget_executions WHERE year = ?
    `;
    const params = [yr];
    if (department) { sql += ' AND department = ?'; params.push(department); }
    if (status) { sql += ' AND status = ?'; params.push(status); }
    sql += ' GROUP BY department, category, subcategory ORDER BY avg_variance_rate DESC LIMIT 200';

    const rows = db.prepare(sql).all(...params);

    // Summary stats
    const summary = db.prepare(`
      SELECT
        COUNT(*) AS total_items,
        SUM(CASE WHEN status = 'green' THEN 1 ELSE 0 END) AS green_count,
        SUM(CASE WHEN status = 'yellow' THEN 1 ELSE 0 END) AS yellow_count,
        SUM(CASE WHEN status = 'red' THEN 1 ELSE 0 END) AS red_count,
        ROUND(AVG(ABS(variance_rate)), 2) AS avg_deviation
      FROM budget_executions WHERE year = ?
    `).get(yr);

    res.json({ success: true, rows, count: rows.length, summary });
  } catch (e) {
    res.json({ success: true, rows: [], count: 0, summary: {}, error: e.message });
  }
});

// ============================================================
// 数据钻取 API (P1 — Drill-down)
// ============================================================
app.post('/api/drilldown', async (req, res) => {
  try {
    const { metric, dimension, year, period, department, companyId } = req.body;
    if (!metric) return res.status(400).json({ error: '缺少 metric 参数' });

    const yr = parseInt(year) || 2025;
    let sql = '';
    let label = '';

    // 根据 metric 和 dimension 决定钻取查询
    if (metric.includes('收入') || metric.includes('营收')) {
      if (dimension === 'department' || dimension === '部门') {
        sql = `SELECT department, month, SUM(value) AS val FROM management_reports WHERE category LIKE '%含税收入%' AND year = ? ${department ? 'AND department = ?' : ''} GROUP BY department, month ORDER BY department, month LIMIT 100`;
        label = '按部门×月份的收入明细';
      } else if (dimension === 'category' || dimension === '科目') {
        sql = `SELECT category, subcategory, month, SUM(value) AS val FROM management_reports WHERE year = ? AND category LIKE '%收入%' ${department ? 'AND department = ?' : ''} GROUP BY category, subcategory, month ORDER BY category, month LIMIT 100`;
        label = '按科目×月份的收入明细';
      } else {
        sql = `SELECT department, category, SUM(value) AS val FROM management_reports WHERE category LIKE '%收入%' AND year = ? GROUP BY department, category ORDER BY department, val DESC LIMIT 50`;
        label = '按部门×科目的收入分布';
      }
    } else if (metric.includes('成本') || metric.includes('费用')) {
      sql = `SELECT department, subcategory, month, SUM(value) AS val FROM management_reports WHERE category LIKE '%成本%' AND year = ? ${department ? 'AND department = ?' : ''} GROUP BY department, subcategory, month ORDER BY department, val DESC LIMIT 100`;
      label = '成本费用明细';
    } else if (metric.includes('毛利') || metric.includes('利润')) {
      sql = `SELECT department, year, month,
        SUM(CASE WHEN category LIKE '%收入%' THEN value ELSE 0 END) AS revenue,
        SUM(CASE WHEN category LIKE '%成本%' THEN value ELSE 0 END) AS cost,
        SUM(CASE WHEN category LIKE '%收入%' THEN value ELSE 0 END) - SUM(CASE WHEN category LIKE '%成本%' THEN value ELSE 0 END) AS gross_profit
        FROM management_reports WHERE year = ? ${department ? 'AND department = ?' : ''}
        GROUP BY department, year, month ORDER BY department, year, month LIMIT 100`;
      label = '毛利构成明细';
    } else {
      // 通用钻取：按部门×月份
      sql = `SELECT department, year, month, category, SUM(value) AS val FROM management_reports WHERE year = ? ${department ? 'AND department = ?' : ''} GROUP BY department, year, month, category ORDER BY department, year, month LIMIT 100`;
      label = '数据明细';
    }

    const params = [yr];
    if (department && sql.includes('AND department = ?')) params.push(department);

    const rows = db.prepare(sql).all(...params);
    const cols = rows.length > 0 ? Object.keys(rows[0]).map(k => ({ key: k, label: k })) : [];

    res.json({ success: true, sql, label, columns: cols, rows, count: rows.length });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

// ============================================================
// #39 Prometheus Metrics Endpoint
// ============================================================
app.get('/metrics', async (req, res) => {
  try {
    const mr = db.prepare('SELECT COUNT(*) AS c FROM management_reports').get()?.c || 0;
    const audits = db.prepare('SELECT COUNT(*) AS c FROM audit_logs').get()?.c || 0;
    const convos = db.prepare('SELECT COUNT(*) AS c FROM conversations').get()?.c || 0;
    const mem = process.memoryUsage();

    const metrics = [
      `# HELP finance_agent_uptime_seconds Server uptime in seconds`,
      `# TYPE finance_agent_uptime_seconds gauge`,
      `finance_agent_uptime_seconds ${process.uptime()}`,
      ``,
      `# HELP finance_agent_db_rows_total Total rows in database tables`,
      `# TYPE finance_agent_db_rows_total gauge`,
      `finance_agent_db_rows_total{table="management_reports"} ${mr}`,
      `finance_agent_db_rows_total{table="audit_logs"} ${audits}`,
      `finance_agent_db_rows_total{table="conversations"} ${convos}`,
      ``,
      `# HELP finance_agent_memory_bytes Memory usage in bytes`,
      `# TYPE finance_agent_memory_bytes gauge`,
      `finance_agent_memory_bytes{type="rss"} ${mem.rss}`,
      `finance_agent_memory_bytes{type="heap_used"} ${mem.heapUsed}`,
      `finance_agent_memory_bytes{type="heap_total"} ${mem.heapTotal}`,
      ``,
      `# HELP finance_agent_llm_enabled Whether LLM is configured`,
      `# TYPE finance_agent_llm_enabled gauge`,
      `finance_agent_llm_enabled ${LLM_ENABLED ? 1 : 0}`,
    ].join('\n');

    res.set('Content-Type', 'text/plain; version=0.0.4');
    res.send(metrics);
  } catch (e) {
    res.status(500).send('# Error collecting metrics\n');
  }
});

// Health check endpoint (enhanced for Docker)
app.get('/api/health', async (_, res) => {
  try {
    let mr = 0, audits = 0, users = 0;
    if (isMysql) {
      try {
        const tables = await db.getTableCounts();
        const mrTable = tables.find(t => t.table === 'mgmt_dwd_management_report_monthly');
        mr = mrTable?.count || 0;
        const kpiTable = tables.find(t => t.table === 'mgmt_bi_department_kpi_monthly');
        if (kpiTable) mr += kpiTable.count;
      } catch(_) {}
    } else {
      mr = (await db.prepare('SELECT COUNT(*) AS c FROM management_reports').get())?.c || 0;
      audits = (await db.prepare('SELECT COUNT(*) AS c FROM audit_logs').get())?.c || 0;
      users = (await db.prepare('SELECT COUNT(*) AS c FROM users').get())?.c || 0;
    }
    // 多表目录记忆信息：已接入的业务表数量 + 全量总行数（体现"全量查询"能力）
    let businessTables = 0, totalRows = 0;
    try {
      const cat = getCatalog();
      if (cat && Array.isArray(cat.tables)) {
        for (const t of cat.tables) {
          if (t.role && t.role !== 'sys') { businessTables++; totalRows += (Number(t.rows) || 0); }
        }
      }
    } catch (_) {}
    res.json({
      status: 'ok',
      uptime: Math.round(process.uptime()),
      version: '2.0.0',
      db: { type: db.type, management_reports: mr, audit_logs: audits, users,
            business_tables: businessTables, total_rows: totalRows },
      llm: { enabled: LLM_ENABLED, model: LLM_MODEL },
    });
  } catch (e) { res.json({ status: 'ok', db: { type: db.type } }); }
});

// 查看「字段→表→链接」目录记忆（哪些字段在哪个表、如何 JOIN）
app.get('/api/schema', (_, res) => {
  try {
    const cat = getCatalog();
    if (!cat) return res.status(404).json({ success: false, error: '目录未加载' });
    // 精简返回：每张表的代号/中文/角色/行数 + 列(代号/中文/真实列/类型) + JOIN链接
    const tables = cat.tables.map(t => ({
      code: t.code, real: t.real, zh: t.zh, role: t.role, note: t.note, rows: t.rows,
      columns: t.columns.map(c => ({ code: c.code, zh: c.zh, real: c.real, type: c.type })),
    }));
    res.json({ success: true, database: cat.database, tableCount: tables.length, tables, joins: cat.joins });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

// 从数据库重新生成目录记忆（introspect -> build -> 热重载），可选 ?rebuild=1 同时重建 schema_dump
app.post('/api/admin/refresh-schema', async (req, res) => {
  try {
    const result = await refreshCatalog();
    res.json({ success: true, ...result, message: '目录记忆已从数据库重建并热重载' });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

// 数据验证API — 直接提交SQL查询数据库，用于核对数字准确性
app.post('/api/verify-sql', async (req, res) => {
  try {
    const { sql } = req.body;
    if (!sql || sql.length > 2000) return res.status(400).json({ success: false, error: 'SQL 无效或过长' });

    const safeSql = validateSql(sql);
    const start = performance.now();
    const rows = db.prepare(safeSql).all();
    const elapsed = Math.round(performance.now() - start);

    // Audit the verification
    auditLogger.logQuery({
      userId: req.user?.userId || 'demo',
      question: '[SQL验证]', generatedSql: sql, executedSql: safeSql,
      rowCount: rows.length, executionTimeMs: elapsed,
      status: 'success', ip: req.ip, action: 'verify',
    });

    const cols = rows.length > 0 ? Object.keys(rows[0]).map(k => ({ key: k, label: k })) : [];
    res.json({
      success: true,
      message: `✅ 验证通过：SQL 可直接在数据库执行，返回 ${rows.length} 行数据`,
      sql: safeSql, columns: cols, rows: rows.slice(0, 100),
      row_count: rows.length, time_ms: elapsed,
    });
  } catch (e) {
    res.status(e.status || 422).json({ success: false, error: e.message || 'SQL 验证失败' });
  }
});

// Ready check for Docker
app.get('/api/ready', async (_, res) => {
  try {
    db.prepare('SELECT 1').get();
    res.json({ ready: true });
  } catch (e) {
    res.status(503).json({ ready: false, error: e.message });
  }
});

app.use(express.static(__dirname));
app.get('/', (_, res) => res.sendFile(join(__dirname, 'demo.html')));

function colLabel(k) {
  const m = {
    // 管理报表
    department: '部门', year: '年', month: '月', category: '科目', subcategory: '二级科目', client: '客户', value: '金额', unit: '单位',
    // 利润表
    revenue: '营业收入', cost: '营业成本', gross_profit: '毛利润', operating_expense: '营业费用', net_profit: '净利润',
    margin: '毛利率(%)', profit_rate: '利润率(%)', expense_ratio: '费用率(%)',
    gross_margin: '毛利率(%)', gross_margin_rate: '毛利率(%)', net_margin_rate: '净利率(%)', operating_margin_rate: '营业利润率(%)',
    profit_margin: '利润率(%)', operating_cost: '运营费用', total_revenue: '营业收入', total_cost: '总成本',
    // 资产负债表
    total_assets: '总资产', current_assets: '流动资产', total_liabilities: '总负债', current_liabilities: '流动负债', equity: '权益',
    debt_ratio: '资产负债率(%)', current_ratio: '流动比率', quick_ratio: '速动比率',
    inventory: '存货', accounts_receivable: '应收账款', accounts_payable: '应付账款',
    interest_bearing_debt: '有息负债', cash: '现金',
    // 现金流量表
    operating_cf: '经营现金流', investing_cf: '投资现金流', financing_cf: '筹资现金流', net_cash_flow: '净现金流',
    fcf: '自由现金流', ocf_to_revenue: '经营现金流占收比(%)',
    // 公司信息
    company_name: '公司', region: '区域', name: '名称', id: 'ID',
    // 通用
    total: '合计', val: '数值', sum_val: '合计',
    // 期间
    period: '期间', quarter: '季度',
    // 预算
    budget: '预算', actual: '实际', variance: '偏差', variance_rate: '偏差率(%)', status: '状态',
    // 财务比率（来自 ratio engine）
    roe: 'ROE(%)', roa: 'ROA(%)', roic: 'ROIC(%)', asset_turnover: '总资产周转率',
    inventory_turnover: '存货周转率', inventory_days: '存货周转天数', ar_turnover: '应收周转率', ar_days: '应收周转天数',
    cash_cycle: '现金循环周期', revenue_growth: '营收增长率(%)', profit_growth: '净利润增长率(%)', asset_growth: '资产增长率(%)',
    interest_coverage: '利息保障倍数', cash_to_debt: '现金流负债比(%)', equity_multiplier: '权益乘数',
    ocf_to_ni: '净利润现金含量',
    // 杜邦分析
    net_margin: '净利率(%)', total_asset_turnover: '总资产周转率', equity_multiplier_dupont: '权益乘数',
  };
  return m[k] || k;
}

const PORT = parseInt(process.env.PORT) || 3000;
app.listen(PORT, () => {
  console.log(`━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`);
  console.log(`  财务智能体 v2.0 → http://localhost:${PORT}`);
  console.log(`  数据库: ${db.type.toUpperCase()}${isMysql ? ' (192.168.20.73/mgmt_finance)' : ''}`);
  console.log(`  LLM: ${LLM_ENABLED ? '已启用 (' + LLM_MODEL + ')' : '未配置'}`);
  console.log(`  安全: AST校验✓ | 字段脱敏${process.env.FIELD_DESENSITIZE === 'false' ? '○' : '✓（代号化+结果脱敏）'} | 审计日志✓ | RBAC✓`);
  console.log(`  监控: /metrics (Prometheus) | /api/health | /api/ready`);
  console.log(`━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`);
});
