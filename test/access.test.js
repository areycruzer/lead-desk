import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer, addUser } from './helpers.js';

async function accessFixture() {
  const server = await startTestServer();
  const { db } = server;
  addUser(db, { id: 1, role: 'manager', team: 'sales' });
  addUser(db, { id: 2, role: 'admin', team: 'sales' });
  const insertLead = db.prepare('INSERT INTO leads (name, email, message, team) VALUES (?, ?, ?, ?)');
  const salesId = Number(insertLead.run('Sales lead', 'sales@mail.example', 'Hello', 'sales').lastInsertRowid);
  const accountsId = Number(
    insertLead.run('Accounts lead', 'accounts@mail.example', 'Hello', 'accounts').lastInsertRowid,
  );
  return { server, db, salesId, accountsId };
}

test('manager lead list is restricted to their team', async () => {
  const { server, db, salesId } = await accessFixture();
  try {
    const res = await server.request('/api/leads', { userId: 1 });
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.map((lead) => lead.id), [salesId]);
  } finally {
    await server.close();
    db.close();
  }
});

test('lead detail and note creation enforce the same team scope', async () => {
  const { server, db, accountsId } = await accessFixture();
  try {
    const detail = await server.request(`/api/leads/${accountsId}`, { userId: 1 });
    assert.equal(detail.status, 404);
    const note = await server.request(`/api/leads/${accountsId}/notes`, {
      method: 'POST',
      userId: 1,
      body: { text: 'Should not be added' },
    });
    assert.equal(note.status, 404);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM notes').get().n, 0);
  } finally {
    await server.close();
    db.close();
  }
});

test('admin retains access to leads in every team', async () => {
  const { server, db, accountsId } = await accessFixture();
  try {
    const list = await server.request('/api/leads', { userId: 2 });
    assert.equal(list.status, 200);
    assert.equal(list.body.length, 2);
    const detail = await server.request(`/api/leads/${accountsId}`, { userId: 2 });
    assert.equal(detail.status, 200);
    assert.equal(detail.body.id, accountsId);
  } finally {
    await server.close();
    db.close();
  }
});

test('list, detail and note routes agree on team and ownership scope', async (t) => {
  const server = await startTestServer();
  const { db, request } = server;
  t.after(async () => {
    await server.close();
    db.close();
  });
  addUser(db, { id: 1, role: 'manager', team: 'sales' });
  addUser(db, { id: 2, role: 'manager', team: 'accounts' });
  addUser(db, { id: 3, role: 'member', team: 'sales' });
  addUser(db, { id: 4, role: 'member', team: 'accounts' });
  addUser(db, { id: 5, role: 'admin', team: 'sales' });

  const lead = db.prepare(`INSERT INTO leads (id, name, email, message, team, owner_id)
    VALUES (?, 'Lead', 'lead@test.example', 'Hello', ?, ?)`);
  lead.run(10, 'sales', 3);
  lead.run(20, 'sales', 1);
  lead.run(30, 'sales', null);
  lead.run(40, 'accounts', null);

  for (const [userId, allowed] of [[1, [10, 20, 30]], [2, [40]], [3, [10, 30]], [4, [40]], [5, [10, 20, 30, 40]]]) {
    const list = await request('/api/leads', { userId });
    assert.equal(list.status, 200);
    assert.deepEqual(list.body.map((row) => row.id).sort((a, b) => a - b), allowed);
    for (const id of [10, 20, 30, 40, 999]) {
      const visible = allowed.includes(id);
      assert.equal((await request(`/api/leads/${id}`, { userId })).status, visible ? 200 : 404);
      const note = await request(`/api/leads/${id}/notes`, {
        method: 'POST', userId, body: { text: 'Follow-up' },
      });
      assert.equal(note.status, visible ? 201 : 404);
    }
  }
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM notes').get().n, 11);
  assert.equal((await request('/api/leads')).status, 401);
  assert.equal((await request('/api/leads/10')).status, 401);
  assert.equal((await request('/api/leads/10/notes', { method: 'POST', body: { text: 'No' } })).status, 401);
});
