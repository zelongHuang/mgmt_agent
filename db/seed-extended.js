/**
 * Demo Data Seeder for Extended Tables
 * Seeds account_balances, budget_executions, and default users.
 */
import crypto from 'crypto';

function hashPassword(password, salt) {
  return crypto.createHash('sha256').update(password + salt).digest('hex');
}

export function seedExtendedData(db) {
  // Check if already seeded
  const abCount = db.prepare('SELECT COUNT(*) AS c FROM account_balances').get()?.c || 0;
  const beCount = db.prepare('SELECT COUNT(*) AS c FROM budget_executions').get()?.c || 0;
  const userCount = db.prepare('SELECT COUNT(*) AS c FROM users').get()?.c || 0;

  // --- Seed account_balances ---
  if (abCount === 0) {
    const companies = db.prepare('SELECT * FROM companies').all();
    const accounts = [
      { code: '1001', name: '库存现金', parent: '', type: 'asset' },
      { code: '1002', name: '银行存款', parent: '', type: 'asset' },
      { code: '1122', name: '应收账款', parent: '', type: 'asset' },
      { code: '1231', name: '其他应收款', parent: '', type: 'asset' },
      { code: '1501', name: '固定资产', parent: '', type: 'asset' },
      { code: '1502', name: '累计折旧', parent: '', type: 'asset' },
      { code: '2202', name: '应付账款', parent: '', type: 'liability' },
      { code: '2203', name: '预收账款', parent: '', type: 'liability' },
      { code: '2241', name: '其他应付款', parent: '', type: 'liability' },
      { code: '2501', name: '长期借款', parent: '', type: 'liability' },
      { code: '4001', name: '实收资本', parent: '', type: 'equity' },
      { code: '4101', name: '盈余公积', parent: '', type: 'equity' },
      { code: '4103', name: '本年利润', parent: '', type: 'equity' },
      { code: '6001', name: '主营业务收入', parent: '', type: 'revenue' },
      { code: '6401', name: '主营业务成本', parent: '', type: 'expense' },
      { code: '6601', name: '销售费用', parent: '', type: 'expense' },
      { code: '6602', name: '管理费用', parent: '', type: 'expense' },
    ];

    const stmt = db.prepare(`INSERT INTO account_balances (company_id, report_date, period, year, account_code, account_name, parent_code, account_type, opening_balance, closing_balance, period_change) VALUES (?,?,?,?,?,?,?,?,?,?,?)`);

    for (const c of companies) {
      for (const yr of [2025, 2026]) {
        const qs = yr === 2026 ? ['Q1', 'Q2'] : ['Q1', 'Q2', 'Q3', 'Q4'];
        for (const q of qs) {
          for (const a of accounts) {
            const base = a.type === 'asset' ? 50000000 : a.type === 'liability' ? 20000000 : a.type === 'equity' ? 30000000 : 10000000;
            const factor = 0.8 + Math.random() * 0.4;
            const opening = Math.round(base * factor * c.id);
            const change = Math.round(opening * (Math.random() - 0.45) * 0.15);
            const closing = opening + change;
            stmt.run(c.id, `${yr}-${q}`, q, yr, a.code, a.name, a.parent, a.type, opening, closing, change);
          }
        }
      }
    }
    console.log(`  Seeded ${(companies.length * 6 * accounts.length)} account balance records`);
  }

  // --- Seed budget_executions ---
  if (beCount === 0) {
    const depts = db.prepare('SELECT DISTINCT department FROM management_reports').all();
    if (depts.length === 0) {
      // Use default departments if management_reports is empty
      depts.push({ department: '金融事业部' }, { department: '大湾战区' }, { department: '解决方案部' });
    }

    const categories = [
      { cat: '（一）含税收入', sub: '' },
      { cat: '（四）律师成本', sub: '' },
      { cat: '（五）运营成本', sub: '人力成本' },
      { cat: '（五）运营成本', sub: '差旅费' },
      { cat: '（六）管理&销售费用', sub: '人力成本' },
      { cat: '（七）人均创收', sub: '' },
      { cat: '（九/八）年度回款率', sub: '' },
    ];

    const stmt = db.prepare(`INSERT INTO budget_executions (department, year, month, category, subcategory, budget_amount, actual_amount, variance, variance_rate, status) VALUES (?,?,?,?,?,?,?,?,?,?)`);

    for (const d of depts) {
      for (let yr of [2025]) {
        for (let m = 1; m <= 12; m++) {
          for (const c of categories) {
            const isRatio = c.cat.includes('率') || c.cat.includes('人均');
            const base = isRatio ? 50 : 500000;
            const budget = Math.round(base * (0.8 + Math.random() * 0.4));
            const actual = Math.round(budget * (0.85 + Math.random() * 0.3));
            const variance = actual - budget;
            const varianceRate = budget !== 0 ? parseFloat(((variance / budget) * 100).toFixed(2)) : 0;
            const isGoodDirection = (isRatio && variance > 0) || (!isRatio && variance < 0);
            const status = Math.abs(varianceRate) < 5 ? 'green' : Math.abs(varianceRate) < 15 ? 'yellow' : 'red';

            stmt.run(d.department, yr, m, c.cat, c.sub, budget, actual, variance, varianceRate, status);
          }
        }
      }
    }
    console.log(`  Seeded ${(depts.length * 12 * categories.length)} budget execution records`);
  }

  // --- Seed default users ---
  if (userCount === 0) {
    const users = [
      { username: 'admin', password: 'admin123', role: 'admin', departments: '[]' },
      { username: 'analyst', password: 'analyst123', role: 'analyst', departments: '[]' },
      { username: 'viewer', password: 'viewer123', role: 'viewer', departments: '["金融事业部","大湾战区"]' },
    ];

    const stmt = db.prepare('INSERT INTO users (username, password_hash, salt, role, departments, active) VALUES (?,?,?,?,?,1)');
    for (const u of users) {
      const salt = crypto.randomBytes(16).toString('hex');
      const hash = hashPassword(u.password, salt);
      stmt.run(u.username, hash, salt, u.role, u.departments);
    }
    console.log('  Seeded 3 default users (admin/analyst/viewer)');
  }
}
