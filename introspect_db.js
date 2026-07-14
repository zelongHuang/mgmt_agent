const mysql = require('mysql2/promise');

function keyMark(k) {
  if (k === 'PRI') return '[PK]';
  if (k === 'MUL') return '[MUL]';
  if (k === 'UNI') return '[UNI]';
  return '';
}

(async () => {
  const conn = await mysql.createConnection({
    host: '192.168.20.73',
    port: 3306,
    user: 'hzl',
    password: '123456qygl',
    database: 'mgmt_finance',
  });

  const [tables] = await conn.query(`SELECT TABLE_NAME, TABLE_ROWS, TABLE_COMMENT
    FROM information_schema.TABLES
    WHERE TABLE_SCHEMA = 'mgmt_finance'
    ORDER BY TABLE_NAME`);
  console.log('=== TABLES (' + tables.length + ') ===');
  console.log(tables.map(t => t.TABLE_NAME + ' | rows~' + t.TABLE_ROWS + ' | ' + (t.TABLE_COMMENT || '')).join('\n'));

  console.log('\n=== COLUMNS ===');
  for (const t of tables) {
    const [cols] = await conn.query(
      `SELECT COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE, COLUMN_KEY, COLUMN_COMMENT
       FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA='mgmt_finance' AND TABLE_NAME=?
       ORDER BY ORDINAL_POSITION`, [t.TABLE_NAME]);
    console.log('\n-- ' + t.TABLE_NAME + ' (' + cols.length + ' cols)');
    const lines = cols.map(function (c) {
      return '   ' + c.COLUMN_NAME + ' ' + c.COLUMN_TYPE + ' ' + keyMark(c.COLUMN_KEY) +
        ' ' + (c.IS_NULLABLE === 'NO' ? 'NOTNULL' : 'null') + ' | ' + (c.COLUMN_COMMENT || '');
    });
    console.log(lines.join('\n'));
  }

  console.log('\n=== FOREIGN KEYS ===');
  const [fks] = await conn.query(
    `SELECT TABLE_NAME, COLUMN_NAME, REFERENCED_TABLE_NAME, REFERENCED_COLUMN_NAME, CONSTRAINT_NAME
     FROM information_schema.KEY_COLUMN_USAGE
     WHERE TABLE_SCHEMA='mgmt_finance' AND REFERENCED_TABLE_NAME IS NOT NULL
     ORDER BY TABLE_NAME`);
  if (fks.length === 0) console.log('(no FK relationships defined in information_schema)');
  else console.log(fks.map(function (f) {
    return '   ' + f.TABLE_NAME + '.' + f.COLUMN_NAME + ' -> ' + f.REFERENCED_TABLE_NAME + '.' + f.REFERENCED_COLUMN_NAME + ' [' + f.CONSTRAINT_NAME + ']';
  }).join('\n'));

  await conn.end();
})().catch(function (e) { console.error('ERR', e.message); process.exit(1); });
