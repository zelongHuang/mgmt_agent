/**
 * MySQL 适配器
 *
 * 前置条件: npm install mysql2
 * 连接字符串: mysql://user:pass@host:3306/dbname
 */

export async function createMysqlAdapter(connectionString) {
  let mysql2;
  try {
    mysql2 = await import('mysql2/promise');
  } catch {
    throw new Error('MySQL 适配器需要安装 mysql2: npm install mysql2');
  }

  const url = new URL(connectionString);
  const dbName = url.pathname.replace(/^\//, '');
  const pool = mysql2.createPool({
    host: url.hostname,
    port: parseInt(url.port || '3306'),
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    database: dbName,
    waitForConnections: true,
    connectionLimit: 5,
    maxIdle: 5,
    idleTimeout: 60000,
    connectTimeout: 10000,
    enableKeepAlive: true,
  });

  // Verify connection works
  const conn = await pool.getConnection();
  console.log(`  MySQL 连接成功: ${url.hostname}:${url.port || 3306}/${dbName}`);
  conn.release();

  return {
    type: 'mysql',

    prepare(sql) {
      return {
        async all(...args) {
          const [rows] = await pool.execute(sql, args);
          return rows;
        },
        async get(...args) {
          const [rows] = await pool.execute(sql, args);
          return rows?.[0] || null;
        },
        async run(...args) {
          const [result] = await pool.execute(sql, args);
          return { changes: result.affectedRows, lastInsertRowid: result.insertId };
        },
      };
    },

    async exec(sql) {
      await pool.execute(sql);
    },

    async getTableCounts() {
      const [rows] = await pool.execute(
        "SELECT TABLE_NAME AS name, TABLE_ROWS AS count FROM information_schema.TABLES WHERE TABLE_SCHEMA = ?",
        [dbName]
      );
      return rows.map(r => ({ table: r.name, count: r.count }));
    },

    async close() { await pool.end(); },
  };
}
