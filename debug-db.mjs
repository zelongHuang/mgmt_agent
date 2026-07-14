import mysql from 'mysql2/promise';

const conn = await mysql.createConnection({
  host: process.env.DB_HOST || 'localhost',
  port: Number(process.env.DB_PORT || 3306),
  user: process.env.DB_USER || 'root',
  password: process.env.DB_PASS || '',
  database: process.env.DB_NAME || 'mgmt_finance',
});

const queries = [
  `SELECT COLUMN_NAME
   FROM INFORMATION_SCHEMA.COLUMNS
   WHERE TABLE_SCHEMA = DATABASE()
     AND TABLE_NAME = 'mgmt_dwd_accounts_receivable_detail'
   ORDER BY ORDINAL_POSITION`,
  `SELECT DISTINCT department
   FROM mgmt_dwd_accounts_receivable_detail
   WHERE department LIKE '%品维%'
   LIMIT 20`,
  `SELECT DISTINCT original_department
   FROM mgmt_dwd_accounts_receivable_detail
   WHERE original_department LIKE '%品维%'
   LIMIT 20`,
  `SELECT DISTINCT customer_name
   FROM mgmt_dwd_accounts_receivable_detail
   WHERE customer_name LIKE '%品维%'
   LIMIT 20`,
  `SELECT DISTINCT company_short_name
   FROM mgmt_dwd_financial_statement
   WHERE company_short_name LIKE '%品维%'
   LIMIT 20`,
  `SELECT report_year, report_month, statement_type, account_item, amount
   FROM mgmt_dwd_financial_statement
   WHERE company_short_name='星法云'
     AND (account_item LIKE '%收入%' OR account_item LIKE '%营业收入%')
   ORDER BY report_year DESC, report_month DESC
   LIMIT 20`,
];

for (const sql of queries) {
  console.log('\n---SQL---\n' + sql);
  try {
    const [rows] = await conn.query(sql);
    console.log(JSON.stringify(rows, null, 2));
  } catch (error) {
    console.log('ERR', error.message);
  }
}

await conn.end();
