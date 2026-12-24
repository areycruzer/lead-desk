import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb, migrate } from '../server/db.js';
import { startTestServer, addUser } from './helpers.js';

const migrationsDir = fileURLToPath(new URL('../server/migrations/', import.meta.url));

function applyLegacyMigration(db, file) {
  db.exec(readFileSync(join(migrationsDir, file), 'utf8'));
  db.prepare('INSERT INTO schema_migrations (name, applied_at) VALUES (?, ?)').run(file, new Date(0).toISOString());
}

test('new migration backfills notes that existed before the content column', async () => {
  const db = openDb(':memory:');
  db.exec('CREATE TABLE schema_migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL)');
  for (const file of ['001_init.sql', '002_notes.sql']) {
    applyLegacyMigration(db, file);
  }
  addUser(db, { id: 1, role: 'admin', team: 'sales' });
  db.prepare("INSERT INTO leads (id, name, email, message, team) VALUES (1, 'Lead', 'lead@mail.example', 'Hello', 'sales')").run();
  db.prepare("INSERT INTO notes (id, lead_id, author_id, body) VALUES (1, 1, 1, 'Existing note')").run();
  applyLegacyMigration(db, '003_notes_content.sql');
  assert.equal(db.prepare('SELECT content FROM notes WHERE id = 1').get().content, null);
  db.prepare(`INSERT INTO notes (id, lead_id, author_id, body, content, created_at)
    VALUES (2, 1, 1, 'Old wording', 'Edited wording', '2099-01-01T00:00:00.000Z')`).run();

  let server;
  try {
    migrate(db, migrationsDir);
    server = await startTestServer({ db });
    const res = await server.request('/api/leads/1', { userId: 1 });
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.notes.map(({ text }) => text), ['Existing note', 'Edited wording']);
    assert.deepEqual(migrate(db, migrationsDir), []);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM notes WHERE content IS NULL').get().n, 0);
  } finally {
    if (server) await server.close();
    db.close();
  }
});

test('fresh seed and new notes store displayable content', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'lead-desk-seed-'));
  const path = join(dir, 'seed.db');
  let db;
  let server;
  t.after(async () => {
    if (server) await server.close();
    if (db) db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  execFileSync(process.execPath, [fileURLToPath(new URL('../server/seed.js', import.meta.url))], {
    env: { ...process.env, DB_PATH: path },
  });
  db = openDb(path);
  const seeded = db.prepare('SELECT lead_id, body, content FROM notes ORDER BY id LIMIT 1').get();
  assert.ok(seeded.body);
  assert.equal(seeded.content, seeded.body);
  server = await startTestServer({ db });
  const endpoint = `/api/leads/${seeded.lead_id}`;
  const note = await server.request(`${endpoint}/notes`, {
    method: 'POST', userId: 1, body: { text: 'New follow-up' },
  });
  assert.equal(note.status, 201);
  const detail = await server.request(endpoint, { userId: 1 });
  assert.ok(detail.body.notes.some(({ text }) => text === seeded.body));
  assert.ok(detail.body.notes.some(({ id, text }) => id === note.body.id && text === 'New follow-up'));
});
