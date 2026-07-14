'use strict';
// 从数据库 introspect 全库结构 -> schema_dump.json
// 用法: ./node.exe introspect_db.cjs
const mysql = require('mysql2/promise');
const fs = require('fs');

const cfg = {
  host: '192.168.20.73',
  port: 3306,
  user: 'hzl',
  password: '123456qygl',
  database: 'mgmt_finance',
  charset: 'utf8mb4',
  connectTimeout: 20000,
};

(async () => {
  let conn;
  try {
    conn = await mysql.createConnection(cfg);
    console.error('connected');

    const [tables] = await conn.query(
      `SELECT TABLE_NAME AS name, TABLE_ROWS AS \`rows\`, TABLE_COMMENT AS comment
       FROM information_schema.TABLES
       WHERE TABLE_SCHEMA = ? ORDER BY TABLE_NAME`, [cfg.database]
    );

    const dump = { database: cfg.database, tables: [] };

    for (const t of tables) {
      const [cols] = await conn.query(
        `SELECT COLUMN_NAME AS name, COLUMN_TYPE AS type, IS_NULLABLE AS nullable,
                COLUMN_KEY AS kkey, COLUMN_DEFAULT AS def, COLUMN_COMMENT AS comment
         FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?
         ORDER BY ORDINAL_POSITION`, [cfg.database, t.name]
      );
      const [fks] = await conn.query(
        `SELECT COLUMN_NAME AS col, REFERENCED_TABLE_NAME AS ref_table,
                REFERENCED_COLUMN_NAME AS ref_col
         FROM information_schema.KEY_COLUMN_USAGE
         WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?
           AND REFERENCED_TABLE_NAME IS NOT NULL`, [cfg.database, t.name]
      );
      dump.tables.push({
        name: t.name,
        rows: Number(t.rows) || 0,
        comment: t.comment || '',
        columns: cols.map(c => ({
          name: c.name,
          type: c.type,
          nullable: c.nullable === 'YES',
          key: c.kkey || '',
          def: c.def,
          comment: c.comment || '',
        })),
        foreign_keys: fks.map(f => ({ col: f.col, ref_table: f.ref_table, ref_col: f.ref_col })),
      });
    }

    fs.writeFileSync('schema_dump.json', JSON.stringify(dump, null, 2), 'utf8');
    console.error('DONE tables=' + dump.tables.length + ' bytes=' + fs.statSync('schema_dump.json').size);
  } catch (e) {
    console.error('ERROR:', e.message);
    process.exitCode = 1;
  } finally {
    if (conn) await conn.end();
  }
})();
