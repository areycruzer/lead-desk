import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb, migrate } from '../server/db.js';
import { startTestServer } from './helpers.js';

const clock = () => new Date('2026-01-15T03:30:00.000Z'); // 9:00 AM IST on 15 January

function addLead(db, createdAt) {
  db.prepare('INSERT INTO leads (name, email, message, team, created_at) VALUES (?, ?, ?, ?, ?)').run(
    'Test Person',
    'test@mail.example',
    'Hello',
    'sales',
    createdAt,
  );
}

test('stats count existing database leads in the current IST day', async () => {
  const db = openDb(':memory:');
  migrate(db);
  addLead(db, '2026-01-15T00:00:00.000Z'); // 5:30 AM IST on 15 January
  addLead(db, '2026-01-14T18:29:59.999Z'); // 11:59:59 PM IST on 14 January
  addLead(db, '2026-01-15T18:30:00.000Z'); // midnight IST on 16 January
  const server = await startTestServer({ db, clock });
  try {
    const res = await server.request('/api/stats');
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { leadsToday: 1 });
  } finally {
    await server.close();
    db.close();
  }
});

test('stats are consistent across app instances sharing a database', async () => {
  const db = openDb(':memory:');
  migrate(db);
  const first = await startTestServer({ db, clock });
  const second = await startTestServer({ db, clock });
  try {
    const created = await first.request('/api/leads', {
      method: 'POST',
      body: { name: 'Test Person', email: 'test@mail.example', message: 'Hello' },
    });
    assert.equal(created.status, 201);
    db.prepare('UPDATE leads SET created_at = ? WHERE id = ?').run('2026-01-15T00:00:00.000Z', created.body.id);

    const firstStats = await first.request('/api/stats');
    const secondStats = await second.request('/api/stats');
    assert.deepEqual(firstStats.body, { leadsToday: 1 });
    assert.deepEqual(secondStats.body, { leadsToday: 1 });
  } finally {
    await Promise.all([first.close(), second.close()]);
    db.close();
  }
});

test('stats roll over at IST midnight while no enquiries are being submitted', async (t) => {
  let now = new Date('2026-01-14T18:29:59.999Z');
  const server = await startTestServer({ clock: () => now });
  t.after(async () => {
    await server.close();
    server.db.close();
  });
  addLead(server.db, '2026-01-14T18:29:59.999Z');
  assert.deepEqual((await server.request('/api/stats')).body, { leadsToday: 1 });
  now = new Date('2026-01-14T18:30:00.000Z');
  assert.deepEqual((await server.request('/api/stats')).body, { leadsToday: 0 });
  addLead(server.db, '2026-01-14T18:30:00.000Z');
  assert.deepEqual((await server.request('/api/stats')).body, { leadsToday: 1 });
});
