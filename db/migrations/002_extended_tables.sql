-- ============================================================
-- 财务智能体 — 扩展数据表 (Migration 002)
--
-- 新增:
--   account_balances      科目余额表
--   budget_executions     预算执行表
--   users                 用户表 (RBAC)
--   conversations         对话表
--   conversation_messages 对话消息表
--   login_attempts        登录尝试表
--
-- 注意: audit_logs 表的 session_id / action / severity 列
-- 由 lib/audit-logger.js 在运行时通过 ALTER TABLE 添加
-- (SQLite 不支持 ADD COLUMN IF NOT EXISTS)
-- ============================================================

-- 科目余额表 (Account Balance Table)
CREATE TABLE IF NOT EXISTS account_balances (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  company_id INTEGER,
  report_date TEXT,
  period TEXT,
  year INTEGER,
  account_code TEXT,
  account_name TEXT,
  parent_code TEXT,
  account_type TEXT,  -- asset, liability, equity, revenue, expense
  opening_balance REAL,
  closing_balance REAL,
  period_change REAL,
  FOREIGN KEY (company_id) REFERENCES companies(id)
);

-- 预算执行表 (Budget Execution Table)
CREATE TABLE IF NOT EXISTS budget_executions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  department TEXT,
  year INTEGER,
  month INTEGER,
  category TEXT,
  subcategory TEXT,
  budget_amount REAL,
  actual_amount REAL,
  variance REAL,
  variance_rate REAL,
  status TEXT,  -- green, yellow, red
  created_at TEXT DEFAULT (datetime('now'))
);

-- 用户表 (Users table for RBAC)
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  salt TEXT NOT NULL,
  role TEXT DEFAULT 'viewer',
  departments TEXT DEFAULT '[]',
  active INTEGER DEFAULT 1,
  created_at TEXT DEFAULT (datetime('now'))
);

-- 对话表 (Conversations)
CREATE TABLE IF NOT EXISTS conversations (
  id TEXT PRIMARY KEY,
  title TEXT,
  user_id TEXT,
  pinned INTEGER DEFAULT 0,
  share_token TEXT,
  share_expires TEXT,
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now'))
);

-- 对话消息表 (Conversation Messages)
CREATE TABLE IF NOT EXISTS conversation_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  conversation_id TEXT,
  role TEXT,
  content TEXT,
  sql TEXT,
  result_summary TEXT,
  entities TEXT,
  created_at TEXT DEFAULT (datetime('now')),
  FOREIGN KEY (conversation_id) REFERENCES conversations(id)
);

-- 登录尝试表 (Login Attempts)
CREATE TABLE IF NOT EXISTS login_attempts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ip TEXT,
  username TEXT,
  success INTEGER,
  created_at TEXT DEFAULT (datetime('now'))
);

-- 增强审计日志表 (add columns if not exist)
-- Note: SQLite doesn't support ADD COLUMN IF NOT EXISTS, so we use a safe approach
-- These columns should be added programmatically in the migration runner

-- 索引 (Indexes)
CREATE INDEX IF NOT EXISTS idx_ab_company ON account_balances(company_id);
CREATE INDEX IF NOT EXISTS idx_ab_period ON account_balances(year, period);
CREATE INDEX IF NOT EXISTS idx_ab_account ON account_balances(account_code);
CREATE INDEX IF NOT EXISTS idx_be_dept ON budget_executions(department, year, month);
CREATE INDEX IF NOT EXISTS idx_be_category ON budget_executions(category);
CREATE INDEX IF NOT EXISTS idx_conv_user ON conversations(user_id);
CREATE INDEX IF NOT EXISTS idx_conv_pinned ON conversations(pinned);
CREATE INDEX IF NOT EXISTS idx_conv_msg ON conversation_messages(conversation_id);
CREATE INDEX IF NOT EXISTS idx_la_ip ON login_attempts(ip, created_at);
