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

test('concurrent migration runners skip migrations committed after their initial scan', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'lead-desk-upgrade-'));
  const path = join(dir, 'shared.db');
  const first = openDb(path);
  const second = openDb(path);
  t.after(() => {
    first.close();
    second.close();
    rmSync(dir, { recursive: true, force: true });
  });

  // Finish the second runner's upgrade just before the first begins writing.
  const exec = first.exec.bind(first);
  let appliedBySecond;
  first.exec = (sql) => {
    if (!appliedBySecond && /^BEGIN\b/.test(sql)) appliedBySecond = migrate(second);
    return exec(sql);
  };
  assert.deepEqual(migrate(first), []);
  assert.ok(appliedBySecond.includes('005_backfill_note_content.sql'));
  assert.deepEqual(
    first.prepare('SELECT name FROM schema_migrations ORDER BY name').all().map(({ name }) => name),
    appliedBySecond,
  );
});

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

    db.prepare(`INSERT INTO notes (lead_id, author_id, body, created_at)
      VALUES (1, 1, 'Legacy writer during rollout', '2099-01-02T00:00:00.000Z')`).run();
    const duringRollout = await server.request('/api/leads/1', { userId: 1 });
    assert.deepEqual(duringRollout.body.notes.map(({ text }) => text), [
      'Existing note', 'Edited wording', 'Legacy writer during rollout',
    ]);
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

test('repeated historical keys are archived without deleting leads or their notes', async (t) => {
  const db = openDb();
  let server;
  t.after(async () => {
    if (server) await server.close();
    db.close();
  });
  db.exec('CREATE TABLE schema_migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL)');
  for (const file of ['001_init.sql', '002_notes.sql', '003_notes_content.sql']) applyLegacyMigration(db, file);
  addUser(db, { id: 1, role: 'admin', team: 'sales' });
  const lead = db.prepare(`INSERT INTO leads (id, name, email, message, submission_id)
    VALUES (?, 'Lead', 'lead@test.example', 'Hello', ?)`);
  lead.run(1, 'duplicate');
  lead.run(2, 'duplicate');
  lead.run(3, null);
  lead.run(4, null);
  db.exec("INSERT INTO notes (lead_id, author_id, body) VALUES (2, 1, 'Preserved note')");
  server = await startTestServer({ db });
  assert.deepEqual(db.prepare('SELECT id, submission_id FROM leads ORDER BY id').all().map(Object.values),
    [[1, 'duplicate'], [2, null], [3, null], [4, null]]);
  assert.deepEqual(db.prepare('SELECT lead_id, submission_id FROM archived_submission_ids').all().map(Object.values),
    [[2, 'duplicate']]);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  const replay = await server.request('/api/leads', {
    method: 'POST', body: { name: 'Lead', email: 'lead@test.example', message: 'Hello', submission_id: 'duplicate' },
  });
  assert.deepEqual(replay, { status: 200, body: { id: 1 } });
  const detail = await server.request('/api/leads/2', { userId: 1 });
  assert.deepEqual(detail.body.notes.map(({ text }) => text), ['Preserved note']);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM outbox').get().n, 0);
});
