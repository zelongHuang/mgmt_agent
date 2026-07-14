-- ============================================================
-- 财务智能体 — 数据库 Schema
-- 适用: MySQL 8.0+ / PostgreSQL 13+
-- ============================================================

-- 创建只读账号（由 DBA 执行）
-- CREATE USER 'ai_reader'@'%' IDENTIFIED BY 'strong_password';
-- GRANT SELECT ON finance.* TO 'ai_reader'@'%';
-- FLUSH PRIVILEGES;

-- 公司表
CREATE TABLE IF NOT EXISTS companies (
    id          BIGINT PRIMARY KEY AUTO_INCREMENT,
    name        VARCHAR(200) NOT NULL COMMENT '公司名称',
    department  VARCHAR(100) COMMENT '所属部门/事业部',
    region      VARCHAR(20)  COMMENT '区域: 华北/华东/华南/西部',
    created_at  TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at  TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    INDEX idx_region (region)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='公司/法人主体信息';

-- 利润表
CREATE TABLE IF NOT EXISTS income_statements (
    id                BIGINT PRIMARY KEY AUTO_INCREMENT,
    company_id        BIGINT NOT NULL,
    report_date       DATE NOT NULL COMMENT '报告期日期',
    period            VARCHAR(10) NOT NULL COMMENT 'Q1/Q2/Q3/Q4/Annual',
    year              INT NOT NULL COMMENT '财年',
    revenue           DECIMAL(18,2) NOT NULL DEFAULT 0 COMMENT '营业收入(元)',
    cost              DECIMAL(18,2) NOT NULL DEFAULT 0 COMMENT '营业成本(元)',
    gross_profit      DECIMAL(18,2) NOT NULL DEFAULT 0 COMMENT '毛利润(元)',
    operating_expense DECIMAL(18,2) NOT NULL DEFAULT 0 COMMENT '营业费用(元)',
    net_profit        DECIMAL(18,2) NOT NULL DEFAULT 0 COMMENT '净利润(元)',
    created_at        TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at        TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    INDEX idx_company_period (company_id, period, year),
    FOREIGN KEY (company_id) REFERENCES companies(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='利润表';

-- 资产负债表
CREATE TABLE IF NOT EXISTS balance_sheets (
    id                  BIGINT PRIMARY KEY AUTO_INCREMENT,
    company_id          BIGINT NOT NULL,
    report_date         DATE NOT NULL,
    period              VARCHAR(10) NOT NULL,
    year                INT NOT NULL,
    total_assets        DECIMAL(18,2) NOT NULL DEFAULT 0 COMMENT '总资产(元)',
    current_assets      DECIMAL(18,2) NOT NULL DEFAULT 0 COMMENT '流动资产(元)',
    total_liabilities   DECIMAL(18,2) NOT NULL DEFAULT 0 COMMENT '总负债(元)',
    current_liabilities DECIMAL(18,2) NOT NULL DEFAULT 0 COMMENT '流动负债(元)',
    equity              DECIMAL(18,2) NOT NULL DEFAULT 0 COMMENT '所有者权益(元)',
    created_at          TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at          TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    INDEX idx_company_period (company_id, period, year),
    FOREIGN KEY (company_id) REFERENCES companies(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='资产负债表';

-- 现金流量表
CREATE TABLE IF NOT EXISTS cash_flows (
    id              BIGINT PRIMARY KEY AUTO_INCREMENT,
    company_id      BIGINT NOT NULL,
    report_date     DATE NOT NULL,
    period          VARCHAR(10) NOT NULL,
    year            INT NOT NULL,
    operating_cf    DECIMAL(18,2) NOT NULL DEFAULT 0 COMMENT '经营活动现金流(元)',
    investing_cf    DECIMAL(18,2) NOT NULL DEFAULT 0 COMMENT '投资活动现金流(元)',
    financing_cf    DECIMAL(18,2) NOT NULL DEFAULT 0 COMMENT '筹资活动现金流(元)',
    net_cash_flow   DECIMAL(18,2) NOT NULL DEFAULT 0 COMMENT '净现金流(元)',
    created_at      TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at      TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    INDEX idx_company_period (company_id, period, year),
    FOREIGN KEY (company_id) REFERENCES companies(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='现金流量表';

-- 审计日志表
CREATE TABLE IF NOT EXISTS audit_logs (
    id                BIGINT PRIMARY KEY AUTO_INCREMENT,
    user_id           VARCHAR(100) COMMENT '用户标识',
    session_id        VARCHAR(100) COMMENT '会话ID',
    question          TEXT COMMENT '用户问题',
    generated_sql     TEXT COMMENT 'LLM生成的SQL',
    executed_sql      TEXT COMMENT '实际执行的SQL',
    row_count         INT DEFAULT 0 COMMENT '返回行数',
    execution_time_ms DECIMAL(10,2) DEFAULT 0 COMMENT '执行耗时(ms)',
    llm_tokens        INT DEFAULT 0 COMMENT 'LLM Token消耗',
    llm_latency_ms    DECIMAL(10,2) DEFAULT 0 COMMENT 'LLM延迟(ms)',
    total_latency_ms  DECIMAL(10,2) DEFAULT 0 COMMENT '端到端延迟(ms)',
    status            VARCHAR(20) DEFAULT 'success' COMMENT 'success/sql_rejected/llm_timeout/execution_error',
    error_message     TEXT COMMENT '错误详情',
    ip                VARCHAR(45) COMMENT '客户端IP',
    user_agent        VARCHAR(500) COMMENT '浏览器UA',
    created_at        TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_user_time (user_id, created_at),
    INDEX idx_status (status),
    INDEX idx_created (created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='审计日志';
