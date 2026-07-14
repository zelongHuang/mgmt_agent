/**
 * Financial Ratios Engine — 20+ built-in financial ratios
 *
 * Computes ratios from raw financial statement data and supports
 * natural-language triggers ("ROE是多少", "流动比率", "应收账款周转天数").
 *
 * @module lib/finance-ratios
 */

// ============================================================
// Ratio definitions
// ============================================================

/**
 * @typedef {Object} RatioDef
 * @property {string} key          Unique key (e.g. 'roe')
 * @property {string} name         Chinese name (e.g. '净资产收益率')
 * @property {string} category     盈利能力|偿债能力|运营效率|成长能力|现金流
 * @property {string} formula      Formula description for display
 * @property {string} unit         % | 倍 | 天 | 元
 * @property {number} goodThreshold  Above this is healthy (for %/倍)
 * @property {number} warnThreshold Above this is warning
 * @property {string} keywords[]   Trigger keywords for NL detection
 * @property {Function} compute    (data) => number|null
 */

// Helper: safe divide
const safeDiv = (a, b) => (b && b !== 0 ? a / b : null);
const pct = (a, b) => (b && b !== 0 ? (a / b) * 100 : null);

/**
 * Build ratio definitions bound to a data shape.
 * Each compute() takes { income, balance, cashflow, prev } where:
 *   income:    { revenue, cost, gross_profit, operating_expense, net_profit }
 *   balance:   { total_assets, current_assets, total_liabilities, current_liabilities, equity, inventory, accounts_receivable, cash }
 *   cashflow:  { operating_cf, investing_cf, financing_cf, net_cash_flow }
 *   prev:      previous period data (for growth ratios)
 */
export function getRatioDefinitions() {
  return [
    // ===== 盈利能力 =====
    {
      key: 'gross_margin', name: '毛利率', category: '盈利能力',
      formula: '毛利润 / 营业收入 × 100%', unit: '%',
      goodThreshold: 30, warnThreshold: 20,
      keywords: ['毛利率', '毛利', 'gross margin'],
      compute: d => pct(d.income?.gross_profit, d.income?.revenue),
    },
    {
      key: 'net_margin', name: '净利率', category: '盈利能力',
      formula: '净利润 / 营业收入 × 100%', unit: '%',
      goodThreshold: 10, warnThreshold: 5,
      keywords: ['净利率', '净利润率', 'net margin'],
      compute: d => pct(d.income?.net_profit, d.income?.revenue),
    },
    {
      key: 'operating_margin', name: '营业利润率', category: '盈利能力',
      formula: '(毛利润 - 营业费用) / 营业收入 × 100%', unit: '%',
      goodThreshold: 15, warnThreshold: 8,
      keywords: ['营业利润率', '经营利润率'],
      compute: d => {
        const op = (d.income?.gross_profit || 0) - (d.income?.operating_expense || 0);
        return pct(op, d.income?.revenue);
      },
    },
    {
      key: 'roe', name: '净资产收益率(ROE)', category: '盈利能力',
      formula: '净利润 / 净资产 × 100%', unit: '%',
      goodThreshold: 15, warnThreshold: 8,
      keywords: ['ROE', '净资产收益率', '权益报酬率'],
      compute: d => pct(d.income?.net_profit, d.balance?.equity),
    },
    {
      key: 'roa', name: '总资产收益率(ROA)', category: '盈利能力',
      formula: '净利润 / 总资产 × 100%', unit: '%',
      goodThreshold: 5, warnThreshold: 3,
      keywords: ['ROA', '总资产收益率'],
      compute: d => pct(d.income?.net_profit, d.balance?.total_assets),
    },
    {
      key: 'roic', name: '投入资本回报率(ROIC)', category: '盈利能力',
      formula: '净利润 / (净资产 + 有息负债) × 100%', unit: '%',
      goodThreshold: 10, warnThreshold: 5,
      keywords: ['ROIC', '投入资本回报率'],
      compute: d => {
        const invested = (d.balance?.equity || 0) + (d.balance?.interest_bearing_debt || 0);
        return pct(d.income?.net_profit, invested);
      },
    },
    {
      key: 'expense_ratio', name: '费用率', category: '盈利能力',
      formula: '营业费用 / 营业收入 × 100%', unit: '%',
      goodThreshold: 15, warnThreshold: 25,
      keywords: ['费用率', '管理费用率', '销售费用率'],
      compute: d => pct(d.income?.operating_expense, d.income?.revenue),
    },

    // ===== 偿债能力 =====
    {
      key: 'current_ratio', name: '流动比率', category: '偿债能力',
      formula: '流动资产 / 流动负债', unit: '倍',
      goodThreshold: 2, warnThreshold: 1,
      keywords: ['流动比率', 'current ratio'],
      compute: d => safeDiv(d.balance?.current_assets, d.balance?.current_liabilities),
    },
    {
      key: 'quick_ratio', name: '速动比率', category: '偿债能力',
      formula: '(流动资产 - 存货) / 流动负债', unit: '倍',
      goodThreshold: 1, warnThreshold: 0.5,
      keywords: ['速动比率', 'quick ratio', '酸性测试'],
      compute: d => {
        const qa = (d.balance?.current_assets || 0) - (d.balance?.inventory || 0);
        return safeDiv(qa, d.balance?.current_liabilities);
      },
    },
    {
      key: 'debt_ratio', name: '资产负债率', category: '偿债能力',
      formula: '总负债 / 总资产 × 100%', unit: '%',
      goodThreshold: 40, warnThreshold: 60,
      keywords: ['资产负债率', '负债率', 'debt ratio', '杠杆率'],
      compute: d => pct(d.balance?.total_liabilities, d.balance?.total_assets),
    },
    {
      key: 'equity_multiplier', name: '权益乘数', category: '偿债能力',
      formula: '总资产 / 净资产', unit: '倍',
      goodThreshold: 3, warnThreshold: 5,
      keywords: ['权益乘数', '财务杠杆'],
      compute: d => safeDiv(d.balance?.total_assets, d.balance?.equity),
    },
    {
      key: 'interest_coverage', name: '利息保障倍数', category: '偿债能力',
      formula: 'EBIT / 利息费用', unit: '倍',
      goodThreshold: 3, warnThreshold: 1.5,
      keywords: ['利息保障倍数', '利息覆盖'],
      compute: d => {
        const ebit = (d.income?.gross_profit || 0) - (d.income?.operating_expense || 0);
        return safeDiv(ebit, d.income?.interest_expense || 1);
      },
    },
    {
      key: 'cash_to_debt', name: '现金流负债比', category: '偿债能力',
      formula: '经营现金流 / 总负债 × 100%', unit: '%',
      goodThreshold: 20, warnThreshold: 10,
      keywords: ['现金流负债比', '现金流量比率'],
      compute: d => pct(d.cashflow?.operating_cf, d.balance?.total_liabilities),
    },

    // ===== 运营效率 =====
    {
      key: 'asset_turnover', name: '总资产周转率', category: '运营效率',
      formula: '营业收入 / 总资产', unit: '次',
      goodThreshold: 0.5, warnThreshold: 0.3,
      keywords: ['总资产周转率', '资产周转'],
      compute: d => safeDiv(d.income?.revenue, d.balance?.total_assets),
    },
    {
      key: 'inventory_turnover', name: '存货周转率', category: '运营效率',
      formula: '营业成本 / 平均存货', unit: '次',
      goodThreshold: 4, warnThreshold: 2,
      keywords: ['存货周转率', '存货周转'],
      compute: d => safeDiv(d.income?.cost, d.balance?.inventory),
    },
    {
      key: 'inventory_days', name: '存货周转天数', category: '运营效率',
      formula: '365 / 存货周转率', unit: '天',
      goodThreshold: 90, warnThreshold: 180,
      keywords: ['存货周转天数', '库存天数', '库龄'],
      compute: d => {
        const turn = safeDiv(d.income?.cost, d.balance?.inventory);
        return turn ? 365 / turn : null;
      },
    },
    {
      key: 'ar_turnover', name: '应收账款周转率', category: '运营效率',
      formula: '营业收入 / 平均应收账款', unit: '次',
      goodThreshold: 6, warnThreshold: 3,
      keywords: ['应收账款周转率', '应收周转'],
      compute: d => safeDiv(d.income?.revenue, d.balance?.accounts_receivable),
    },
    {
      key: 'ar_days', name: '应收账款周转天数', category: '运营效率',
      formula: '365 / 应收账款周转率', unit: '天',
      goodThreshold: 60, warnThreshold: 120,
      keywords: ['应收账款周转天数', '应收天数', '回款周期', '账龄'],
      compute: d => {
        const turn = safeDiv(d.income?.revenue, d.balance?.accounts_receivable);
        return turn ? 365 / turn : null;
      },
    },
    {
      key: 'cash_cycle', name: '现金循环周期', category: '运营效率',
      formula: '存货周转天数 + 应收账款周转天数 - 应付账款周转天数', unit: '天',
      goodThreshold: 60, warnThreshold: 120,
      keywords: ['现金循环周期', '现金周期', '经营周期'],
      compute: d => {
        const invTurn = safeDiv(d.income?.cost, d.balance?.inventory);
        const arTurn = safeDiv(d.income?.revenue, d.balance?.accounts_receivable);
        const apTurn = safeDiv(d.income?.cost, d.balance?.accounts_payable);
        const invDays = invTurn ? 365 / invTurn : 0;
        const arDays = arTurn ? 365 / arTurn : 0;
        const apDays = apTurn ? 365 / apTurn : 0;
        return invDays + arDays - apDays;
      },
    },

    // ===== 成长能力 =====
    {
      key: 'revenue_growth', name: '营收增长率', category: '成长能力',
      formula: '(本期营收 - 上期营收) / 上期营收 × 100%', unit: '%',
      goodThreshold: 10, warnThreshold: 0,
      keywords: ['营收增长率', '收入增长', '营收增速'],
      compute: d => {
        if (!d.prev?.income?.revenue) return null;
        return pct(d.income?.revenue - d.prev.income.revenue, d.prev.income.revenue);
      },
    },
    {
      key: 'profit_growth', name: '净利润增长率', category: '成长能力',
      formula: '(本期净利 - 上期净利) / 上期净利 × 100%', unit: '%',
      goodThreshold: 15, warnThreshold: 0,
      keywords: ['净利润增长率', '利润增长', '净利增速'],
      compute: d => {
        if (!d.prev?.income?.net_profit) return null;
        return pct(d.income?.net_profit - d.prev.income.net_profit, d.prev.income.net_profit);
      },
    },
    {
      key: 'asset_growth', name: '总资产增长率', category: '成长能力',
      formula: '(本期总资产 - 上期总资产) / 上期总资产 × 100%', unit: '%',
      goodThreshold: 8, warnThreshold: 0,
      keywords: ['资产增长率', '总资产增长'],
      compute: d => {
        if (!d.prev?.balance?.total_assets) return null;
        return pct(d.balance?.total_assets - d.prev.balance.total_assets, d.prev.balance.total_assets);
      },
    },

    // ===== 现金流 =====
    {
      key: 'ocf_to_revenue', name: '经营现金流占收比', category: '现金流',
      formula: '经营现金流 / 营业收入 × 100%', unit: '%',
      goodThreshold: 10, warnThreshold: 5,
      keywords: ['现金流占收比', '经营现金流率'],
      compute: d => pct(d.cashflow?.operating_cf, d.income?.revenue),
    },
    {
      key: 'fcf', name: '自由现金流', category: '现金流',
      formula: '经营现金流 + 投资现金流', unit: '元',
      goodThreshold: 0, warnThreshold: null,
      keywords: ['自由现金流', 'FCF', '自由现金'],
      compute: d => (d.cashflow?.operating_cf || 0) + (d.cashflow?.investing_cf || 0),
    },
    {
      key: 'ocf_to_ni', name: '净利润现金含量', category: '现金流',
      formula: '经营现金流 / 净利润', unit: '倍',
      goodThreshold: 1, warnThreshold: 0.5,
      keywords: ['净利润现金含量', '利润含金量', '现金净利润比'],
      compute: d => safeDiv(d.cashflow?.operating_cf, d.income?.net_profit),
    },
  ];
}

// ============================================================
// Ratio Engine
// ============================================================

/**
 * Create a financial ratio engine bound to a database adapter.
 * @param {object} db - Database adapter
 */
export function createRatioEngine(db) {
  const definitions = getRatioDefinitions();

  /**
   * Fetch raw financial data for a company and period.
   * @param {number} companyId
   * @param {string} period  e.g. 'Q1'
   * @param {number} year
   * @returns {object} { income, balance, cashflow, prev }
   */
  function fetchFinancialData(companyId, period, year) {
    const income = db.prepare(
      `SELECT revenue, cost, gross_profit, operating_expense, net_profit
       FROM income_statements WHERE company_id = ? AND period = ? AND year = ?`
    ).get(companyId, period, year);

    const balance = db.prepare(
      `SELECT total_assets, current_assets, total_liabilities, current_liabilities, equity
       FROM balance_sheets WHERE company_id = ? AND period = ? AND year = ?`
    ).get(companyId, period, year);

    const cashflow = db.prepare(
      `SELECT operating_cf, investing_cf, financing_cf, net_cash_flow
       FROM cash_flows WHERE company_id = ? AND period = ? AND year = ?`
    ).get(companyId, period, year);

    // Previous period (same period, last year) for growth ratios
    const prevIncome = db.prepare(
      `SELECT revenue, net_profit FROM income_statements WHERE company_id = ? AND period = ? AND year = ?`
    ).get(companyId, period, year - 1);
    const prevBalance = db.prepare(
      `SELECT total_assets FROM balance_sheets WHERE company_id = ? AND period = ? AND year = ?`
    ).get(companyId, period, year - 1);

    return {
      income: income || {},
      balance: balance || {},
      cashflow: cashflow || {},
      prev: { income: prevIncome || {}, balance: prevBalance || {} },
    };
  }

  /**
   * Compute all ratios for a company/period.
   * @param {number} companyId
   * @param {string} period
   * @param {number} year
   * @returns {Array} computed ratios with status (good/warn/bad)
   */
  function computeAll(companyId, period, year) {
    const data = fetchFinancialData(companyId, period, year);
    const companyName = db.prepare('SELECT name FROM companies WHERE id = ?').get(companyId)?.name || '';

    return definitions.map(def => {
      const value = def.compute(data);
      let status = 'unknown';
      if (value !== null && value !== undefined && !isNaN(value)) {
        // For ratios where lower is better (debt_ratio, expense_ratio, ar_days, inventory_days, cash_cycle),
        // invert the threshold logic
        const lowerIsBetter = ['debt_ratio', 'expense_ratio', 'ar_days', 'inventory_days', 'cash_cycle', 'equity_multiplier'].includes(def.key);
        if (lowerIsBetter) {
          if (value <= def.goodThreshold) status = 'good';
          else if (value <= def.warnThreshold) status = 'warn';
          else status = 'bad';
        } else {
          if (def.warnThreshold === null) {
            status = value >= def.goodThreshold ? 'good' : 'warn';
          } else {
            if (value >= def.goodThreshold) status = 'good';
            else if (value >= def.warnThreshold) status = 'warn';
            else status = 'bad';
          }
        }
      }
      return {
        key: def.key,
        name: def.name,
        category: def.category,
        formula: def.formula,
        unit: def.unit,
        value: value !== null ? Math.round(value * 100) / 100 : null,
        status,
        company: companyName,
        period,
        year,
      };
    });
  }

  /**
   * Compute ratios for all companies in a period.
   */
  function computeAllCompanies(period, year) {
    const companies = db.prepare('SELECT id, name FROM companies ORDER BY id').all();
    return companies.map(c => ({
      company: c,
      ratios: computeAll(c.id, period, year),
    }));
  }

  /**
   * Detect ratio keywords in a user question.
   * @param {string} question
   * @returns {Array} matching ratio definitions
   */
  function detectRatios(question) {
    const q = question.toLowerCase();
    return definitions.filter(def =>
      def.keywords.some(kw => q.includes(kw.toLowerCase()))
    );
  }

  /**
   * Get a specific ratio by key.
   */
  function getRatio(key) {
    return definitions.find(d => d.key === key);
  }

  /**
   * Get all ratio definitions (for display / prompt building).
   */
  function listRatios() {
    return definitions.map(d => ({
      key: d.key, name: d.name, category: d.category,
      formula: d.formula, unit: d.unit,
      goodThreshold: d.goodThreshold, warnThreshold: d.warnThreshold,
      keywords: d.keywords,
    }));
  }

  return { computeAll, computeAllCompanies, detectRatios, getRatio, listRatios, fetchFinancialData };
}
