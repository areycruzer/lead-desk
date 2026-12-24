import { DatabaseSync } from 'node:sqlite';
import { readdirSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const MIGRATIONS_DIR = join(dirname(fileURLToPath(import.meta.url)), 'migrations');

export function openDb(path = ':memory:') {
  const db = new DatabaseSync(path);
  db.exec('PRAGMA foreign_keys = ON');
  if (path !== ':memory:') {
    db.exec('PRAGMA busy_timeout = 5000');
    db.exec('PRAGMA journal_mode = WAL');
  }
  return db;
}

// Applies every migration file that has not been applied yet, in name order.
export function migrate(db, dir = MIGRATIONS_DIR) {
  db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL)');
  const applied = new Set(db.prepare('SELECT name FROM schema_migrations').all().map((r) => r.name));
  const findApplied = db.prepare('SELECT 1 FROM schema_migrations WHERE name = ?');
  const recordApplied = db.prepare('INSERT INTO schema_migrations (name, applied_at) VALUES (?, ?)');
  const files = readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
  const ran = [];
  for (const file of files) {
    if (applied.has(file)) continue;
    db.exec('BEGIN IMMEDIATE');
    try {
      // Another instance may have committed this migration since our initial scan.
      if (findApplied.get(file)) {
        db.exec('COMMIT');
        continue;
      }
      db.exec(readFileSync(join(dir, file), 'utf8'));
      recordApplied.run(file, new Date().toISOString());
      db.exec('COMMIT');
      ran.push(file);
    } catch (err) {
      db.exec('ROLLBACK');
      throw new Error(`Migration ${file} failed: ${err.message}`);
    }
  }
  return ran;
}
