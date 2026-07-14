/**
 * Database Migration Runner
 * Runs SQL migration files in order and tracks applied migrations.
 */
import { readFileSync, readdirSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));

export async function runMigrations(db) {
  // Create migrations tracking table
  db.exec(`
    CREATE TABLE IF NOT EXISTS _migrations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      filename TEXT UNIQUE NOT NULL,
      applied_at TEXT DEFAULT (datetime('now'))
    )
  `);

  const migrationsDir = join(__dirname, 'migrations');
  let files = [];
  try {
    files = readdirSync(migrationsDir).filter(f => f.endsWith('.sql')).sort();
  } catch (e) {
    console.log('No migrations directory found, skipping');
    return { applied: 0, skipped: 0 };
  }

  let applied = 0;
  let skipped = 0;

  for (const file of files) {
    const already = db.prepare('SELECT id FROM _migrations WHERE filename = ?').get(file);
    if (already) {
      skipped++;
      continue;
    }

    try {
      const sql = readFileSync(join(migrationsDir, file), 'utf-8');
      db.exec(sql);
      db.prepare('INSERT INTO _migrations (filename) VALUES (?)').run(file);
      applied++;
      console.log(`  Migration applied: ${file}`);
    } catch (e) {
      // Column already exists is OK
      if (e.message.includes('duplicate column') || e.message.includes('already exists')) {
        db.prepare('INSERT OR IGNORE INTO _migrations (filename) VALUES (?)').run(file);
        skipped++;
      } else {
        console.error(`  Migration failed: ${file}`, e.message);
        throw e;
      }
    }
  }

  // Add audit_logs columns if missing (safe ALTER)
  const auditCols = db.prepare("PRAGMA table_info(audit_logs)").all();
  const colNames = auditCols.map(c => c.name);
  if (!colNames.includes('session_id')) {
    try { db.exec('ALTER TABLE audit_logs ADD COLUMN session_id TEXT'); } catch (_) {}
  }
  if (!colNames.includes('action')) {
    try { db.exec('ALTER TABLE audit_logs ADD COLUMN action TEXT DEFAULT \'query\''); } catch (_) {}
  }
  if (!colNames.includes('severity')) {
    try { db.exec('ALTER TABLE audit_logs ADD COLUMN severity TEXT DEFAULT \'info\''); } catch (_) {}
  }

  console.log(`Migrations: ${applied} applied, ${skipped} skipped`);
  return { applied, skipped };
}
