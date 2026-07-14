/**
 * 数据库适配器工厂
 *
 * 根据 DB_TYPE 环境变量自动选择适配器:
 *   - sqlite (默认): 本地文件，零配置
 *   - mysql:         MySQL 5.7+ / MariaDB
 *   - postgres:      PostgreSQL 13+
 *
 * 用法:
 *   import { createAdapter } from './db/adapter.js';
 *   const db = await createAdapter();
 */
import { createSqliteAdapter } from './sqlite.js';

export async function createAdapter() {
  const dbType = (process.env.DB_TYPE || 'sqlite').toLowerCase();

  switch (dbType) {
    case 'postgres':
    case 'postgresql': {
      const { createPostgresAdapter } = await import('./postgres.js');
      const dsn = process.env.DB_DSN || process.env.DATABASE_URL;
      if (!dsn) throw new Error('PostgreSQL 需要设置 DB_DSN 环境变量');
      return createPostgresAdapter(dsn);
    }
    case 'mysql':
    case 'mariadb': {
      const { createMysqlAdapter } = await import('./mysql.js');
      const host = process.env.DB_HOST || 'localhost';
      const port = process.env.DB_PORT || '3306';
      const user = process.env.DB_USER || 'ai_reader';
      const pass = process.env.DB_PASS || '';
      const name = process.env.DB_NAME || 'finance';
      const dsn = `mysql://${encodeURIComponent(user)}:${encodeURIComponent(pass)}@${host}:${port}/${name}`;
      return createMysqlAdapter(dsn);
    }
    case 'sqlite':
    default: {
      const path = process.env.DB_PATH || './finance.db';
      return createSqliteAdapter(path);
    }
  }
}
