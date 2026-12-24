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
