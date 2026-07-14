/**
 * Seed demo financial statement data (companies, income, balance, cashflow)
 * This populates the income_statements, balance_sheets, cash_flows tables
 * with the same demo data used by the frontend.
 */
import crypto from 'crypto';

export function seedFinancialStatements(db) {
  const coCount = db.prepare('SELECT COUNT(*) AS c FROM companies').get()?.c || 0;
  const incCount = db.prepare('SELECT COUNT(*) AS c FROM income_statements').get()?.c || 0;

  if (coCount > 0 && incCount > 0) {
    console.log('  Financial statements already seeded, skipping');
    return;
  }

  // Clear existing (in case partial)
  db.exec('DELETE FROM income_statements');
  db.exec('DELETE FROM balance_sheets');
  db.exec('DELETE FROM cash_flows');
  if (coCount === 0) db.exec('DELETE FROM companies');

  const COMPANIES = [
    { id: 1, name: '星辰科技有限公司', region: '华北' },
    { id: 2, name: '远航制造集团', region: '华东' },
    { id: 3, name: '绿洲能源股份', region: '华南' },
    { id: 4, name: '北极光半导体', region: '华北' },
    { id: 5, name: '深海生物科技', region: '华南' },
  ];

  // Insert companies
  const coStmt = db.prepare('INSERT INTO companies (id, name, region) VALUES (?, ?, ?)');
  for (const c of COMPANIES) {
    coStmt.run(c.id, c.name, c.region);
  }

  function getCostRate(id) { return id === 1 ? 0.50 : id === 2 ? 0.62 : id === 3 ? 0.55 : id === 4 ? 0.45 : 0.58; }
  function getOpexRate(id) { return id === 1 ? 0.18 : id === 2 ? 0.15 : id === 3 ? 0.20 : id === 4 ? 0.22 : 0.17; }
  function getRevenueBase(id) { return id === 1 ? 150e6 : id === 2 ? 280e6 : id === 3 ? 90e6 : id === 4 ? 210e6 : 130e6; }
  function getAssetBase(id) { return id === 1 ? 500e6 : id === 2 ? 1200e6 : id === 3 ? 350e6 : id === 4 ? 800e6 : 450e6; }
  function getLiabilityRate(id) { return id === 1 ? 0.35 : id === 2 ? 0.45 : id === 3 ? 0.40 : id === 4 ? 0.30 : 0.38; }
  function getCfBase(id) { return id === 1 ? 30e6 : id === 2 ? 50e6 : id === 3 ? 15e6 : id === 4 ? 40e6 : 20e6; }
  function getGrowthBonus(id) { return id === 4 ? 0.08 : id === 5 ? 0.06 : 0; }

  const incStmt = db.prepare(`INSERT INTO income_statements (company_id, report_date, period, year, revenue, cost, gross_profit, operating_expense, net_profit) VALUES (?,?,?,?,?,?,?,?,?)`);
  const bsStmt = db.prepare(`INSERT INTO balance_sheets (company_id, report_date, period, year, total_assets, current_assets, total_liabilities, current_liabilities, equity) VALUES (?,?,?,?,?,?,?,?,?)`);
  const cfStmt = db.prepare(`INSERT INTO cash_flows (company_id, report_date, period, year, operating_cf, investing_cf, financing_cf, net_cash_flow) VALUES (?,?,?,?,?,?,?,?)`);

  let incCount2 = 0, bsCount = 0, cfCount = 0;

  for (const c of COMPANIES) {
    const base = getRevenueBase(c.id), cr = getCostRate(c.id), oe = getOpexRate(c.id);
    const ab = getAssetBase(c.id), lr = getLiabilityRate(c.id), cb = getCfBase(c.id);

    for (const yr of [2024, 2025, 2026]) {
      const qs = yr === 2026 ? ['Q1', 'Q2'] : ['Q1', 'Q2', 'Q3', 'Q4'];
      qs.forEach((q, qi) => {
        const g = 1 + 0.05 * qi + getGrowthBonus(c.id);
        const rev = Math.round(base * g * (0.95 + Math.random() * 0.1));
        const cost = Math.round(rev * cr);
        const gp = rev - cost;
        const opex = Math.round(rev * oe);
        const np = gp - opex;

        incStmt.run(c.id, `${yr}-${q}`, q, yr, rev, cost, gp, opex, np);
        incCount2++;

        const ta = Math.round(ab * (0.97 + Math.random() * 0.06));
        const tl = Math.round(ta * lr);
        const ca = Math.round(ta * 0.45);
        const cl = Math.round(tl * 0.55);
        const eq = ta - tl;

        bsStmt.run(c.id, `${yr}-${q}`, q, yr, ta, ca, tl, cl, eq);
        bsCount++;

        const op = Math.round(cb * (1 + (Math.random() - 0.5) * 0.3));
        const inv = Math.round(-cb * (0.2 + Math.random() * 0.3));
        const fin = Math.round(cb * (Math.random() - 0.5) * 0.3);
        const ncf = op + inv + fin;

        cfStmt.run(c.id, `${yr}-${q}`, q, yr, op, inv, fin, ncf);
        cfCount++;
      });
    }
  }

  console.log(`  Seeded: ${COMPANIES.length} companies, ${incCount2} income, ${bsCount} balance, ${cfCount} cashflow records`);

  // Also seed account_balances (since it was 0)
  const abCount = db.prepare('SELECT COUNT(*) AS c FROM account_balances').get()?.c || 0;
  if (abCount === 0) {
    const accounts = [
      { code: '1001', name: '库存现金', type: 'asset' },
      { code: '1002', name: '银行存款', type: 'asset' },
      { code: '1122', name: '应收账款', type: 'asset' },
      { code: '1231', name: '其他应收款', type: 'asset' },
      { code: '1501', name: '固定资产', type: 'asset' },
      { code: '1502', name: '累计折旧', type: 'asset' },
      { code: '2202', name: '应付账款', type: 'liability' },
      { code: '2203', name: '预收账款', type: 'liability' },
      { code: '2501', name: '长期借款', type: 'liability' },
      { code: '4001', name: '实收资本', type: 'equity' },
      { code: '4103', name: '本年利润', type: 'equity' },
      { code: '6001', name: '主营业务收入', type: 'revenue' },
      { code: '6401', name: '主营业务成本', type: 'expense' },
    ];

    const abStmt = db.prepare(`INSERT INTO account_balances (company_id, report_date, period, year, account_code, account_name, account_type, opening_balance, closing_balance, period_change) VALUES (?,?,?,?,?,?,?,?,?,?)`);

    let abCount2 = 0;
    for (const c of COMPANIES) {
      for (const yr of [2025, 2026]) {
        const qs = yr === 2026 ? ['Q1', 'Q2'] : ['Q1', 'Q2', 'Q3', 'Q4'];
        for (const q of qs) {
          for (const a of accounts) {
            const base2 = a.type === 'asset' ? 50000000 : a.type === 'liability' ? 20000000 : a.type === 'equity' ? 30000000 : 10000000;
            const factor = 0.8 + Math.random() * 0.4;
            const opening = Math.round(base2 * factor * c.id);
            const change = Math.round(opening * (Math.random() - 0.45) * 0.15);
            const closing = opening + change;
            abStmt.run(c.id, `${yr}-${q}`, q, yr, a.code, a.name, a.type, opening, closing, change);
            abCount2++;
          }
        }
      }
    }
    console.log(`  Seeded: ${abCount2} account balance records`);
  }

  // --- Seed demo management_reports (minimal demo data) ---
  const mrCount = db.prepare('SELECT COUNT(*) AS c FROM management_reports').get()?.c || 0;
  if (mrCount === 0) {
    const demos = [
      { dept: '金融事业部', cat: '（一）含税收入', sub: '', vals: [8230000,7560000,9140000,8820000,7950000,10450000,8800000,7620000,9500000,9100000,8200000,10780000] },
      { dept: '大湾战区',   cat: '（一）含税收入', sub: '', vals: [5620000,5180000,6340000,6050000,5480000,7120000,6000000,5230000,6550000,6210000,5550000,7340000] },
      { dept: '解决方案部',  cat: '（一）含税收入', sub: '', vals: [3450000,3120000,3980000,3750000,3310000,4450000,3780000,3180000,4100000,3880000,3420000,4680000] },
      { dept: '金融事业部', cat: '（四）律师成本', sub: '', vals: [4115000,3780000,4570000,4410000,3975000,5225000,4400000,3810000,4750000,4550000,4100000,5390000] },
      { dept: '大湾战区',   cat: '（四）律师成本', sub: '', vals: [2810000,2590000,3170000,3025000,2740000,3560000,3000000,2615000,3275000,3105000,2775000,3670000] },
      { dept: '解决方案部',  cat: '（四）律师成本', sub: '', vals: [1725000,1560000,1990000,1875000,1655000,2225000,1890000,1590000,2050000,1940000,1710000,2340000] },
      { dept: '金融事业部', cat: '（二）毛利率', sub: '', vals: [50, 52, 48, 49, 51, 50, 52, 51, 47, 50, 53, 49] },
      { dept: '大湾战区',   cat: '（二）毛利率', sub: '', vals: [48, 50, 47, 49, 50, 48, 51, 49, 46, 48, 52, 50] },
      { dept: '解决方案部',  cat: '（二）毛利率', sub: '', vals: [45, 47, 44, 46, 48, 45, 47, 46, 43, 45, 49, 47] },
      { dept: '金融事业部', cat: '（五）运营成本', sub: '人力成本', vals: [1850000, 1800000, 1920000, 1880000, 1820000, 1980000, 1900000, 1850000, 1950000, 1920000, 1840000, 2000000] },
      { dept: '大湾战区',   cat: '（五）运营成本', sub: '人力成本', vals: [1250000, 1220000, 1300000, 1270000, 1230000, 1350000, 1280000, 1240000, 1320000, 1300000, 1250000, 1380000] },
      { dept: '解决方案部',  cat: '（五）运营成本', sub: '人力成本', vals: [850000, 820000, 890000, 860000, 830000, 920000, 880000, 840000, 900000, 880000, 840000, 940000] },
    ];

    const mrStmt = db.prepare('INSERT INTO management_reports (department, year, month, category, subcategory, client, value, unit) VALUES (?,?,?,?,?,?,?,?)');
    let mrRows = 0;
    for (const d of demos) {
      for (let m = 0; m < 12; m++) {
        mrStmt.run(d.dept, 2025, m + 1, d.cat, d.sub, '', d.vals[m], d.cat.includes('率') ? '%' : '元');
        mrRows++;
      }
    }
    console.log(`  Seeded: ${mrRows} demo management_report records`);
  }
}
