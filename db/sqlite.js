/**
 * SQLite 适配器 — 基于 Node.js 内置 node:sqlite
 */
import { DatabaseSync } from 'node:sqlite';

export function createSqliteAdapter(dbPath) {
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA foreign_keys = ON');
  // query_only 在 server.js 初始化完成后单独设置

  return {
    type: 'sqlite',

    prepare(sql) {
      const stmt = db.prepare(sql);
      return {
        all(...args) { return stmt.all(...args); },
        get(...args) { return stmt.get(...args); },
        run(...args) { return stmt.run(...args); },
      };
    },

    exec(sql) {
      return db.exec(sql);
    },

    // 获取表列表（用于健康检查）
    getTableCounts() {
      const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all();
      return tables.map(t => ({
        table: t.name,
        count: db.prepare(`SELECT COUNT(*) AS c FROM ${t.name}`).get().c,
      }));
    },

    close() { db.close(); },
  };
}
