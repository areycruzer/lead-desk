import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb, migrate } from '../server/db.js';
import { startTestServer, addUser } from './helpers.js';

const migrationsDir = fileURLToPath(new URL('../server/migrations/', import.meta.url));

test('new migration backfills notes that existed before the content column', async () => {
  const db = openDb(':memory:');
  db.exec('CREATE TABLE schema_migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL)');
  for (const file of ['001_init.sql', '002_notes.sql']) {
    db.exec(readFileSync(join(migrationsDir, file), 'utf8'));
    db.prepare('INSERT INTO schema_migrations (name, applied_at) VALUES (?, ?)').run(file, new Date(0).toISOString());
  }
  addUser(db, { id: 1, role: 'admin', team: 'sales' });
  db.prepare("INSERT INTO leads (id, name, email, message, team) VALUES (1, 'Lead', 'lead@mail.example', 'Hello', 'sales')").run();
  db.prepare("INSERT INTO notes (id, lead_id, author_id, body) VALUES (1, 1, 1, 'Existing note')").run();

  let server;
  try {
    migrate(db, migrationsDir);
    server = await startTestServer({ db });
    const res = await server.request('/api/leads/1', { userId: 1 });
    assert.equal(res.status, 200);
    assert.equal(res.body.notes.length, 1);
    assert.equal(res.body.notes[0].text, 'Existing note');
  } finally {
    if (server) await server.close();
    db.close();
  }
});
