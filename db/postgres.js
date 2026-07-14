/**
 * PostgreSQL 适配器
 *
 * 前置条件: npm install pg
 * 连接字符串: postgresql://user:pass@host:5432/dbname
 *
 * 安全说明:
 *   - 数据库账号仅授予 SELECT + USAGE 权限
 *   - GRANT CONNECT ON DATABASE finance TO ai_reader;
 *   - GRANT USAGE ON SCHEMA public TO ai_reader;
 *   - GRANT SELECT ON ALL TABLES IN SCHEMA public TO ai_reader;
 */

export function createPostgresAdapter(connectionString) {
  let pg;
  try {
    pg = await import('pg');
  } catch {
    throw new Error('PostgreSQL 适配器需要安装 pg: npm install pg');
  }

  const pool = new pg.Pool({
    connectionString,
    max: 5,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 10000,
    // 所有连接设为只读
    options: '-c default_transaction_read_only=on -c statement_timeout=30000',
  });

  return {
    type: 'postgres',

    prepare(sql) {
      // pg 用 $1, $2 占位符，和 SQLite 的 ? 不同
      let idx = 0;
      const pgSql = sql.replace(/\?/g, () => `$${++idx}`);

      return {
        async all(...args) {
          const result = await pool.query(pgSql, args);
          return result.rows;
        },
        async get(...args) {
          const result = await pool.query(pgSql, args);
          return result.rows?.[0] || null;
        },
        async run(...args) {
          const result = await pool.query(pgSql, args);
          return { changes: result.rowCount, lastInsertRowid: null };
        },
      };
    },

    async exec(sql) {
      await pool.query(sql);
    },

    async getTableCounts() {
      const result = await pool.query(
        "SELECT tablename AS name, n_live_tup AS count FROM pg_stat_user_tables ORDER BY name"
      );
      return result.rows.map(r => ({ table: r.name, count: parseInt(r.count) }));
    },

    async close() { await pool.end(); },
  };
}
