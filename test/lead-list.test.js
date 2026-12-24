import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer, addUser } from './helpers.js';

test('lead list uses a constant number of queries and preserves display fields', async () => {
  const server = await startTestServer();
  const { db } = server;
  const originalPrepare = db.prepare.bind(db);
  try {
    addUser(db, { id: 1, role: 'admin', team: 'sales' });
    addUser(db, { id: 2, role: 'member', team: 'sales' });
    const insertLead = db.prepare(
      'INSERT INTO leads (name, email, message, team, owner_id) VALUES (?, ?, ?, ?, ?)',
    );
    const insertNote = db.prepare('INSERT INTO notes (lead_id, author_id, body, content) VALUES (?, ?, ?, ?)');
    let firstLeadId;
    for (let i = 0; i < 4; i += 1) {
      const result = insertLead.run(`Lead ${i}`, `lead${i}@mail.example`, 'Hello', 'sales', 2);
      firstLeadId ??= Number(result.lastInsertRowid);
      if (i === 0) {
        insertNote.run(firstLeadId, 2, 'First note', 'First note');
        insertNote.run(firstLeadId, 2, 'Second note', 'Second note');
      }
    }

    let queryCount = 0;
    db.prepare = (...args) => {
      queryCount += 1;
      return originalPrepare(...args);
    };
    const res = await server.request('/api/leads', { userId: 1 });
    assert.equal(res.status, 200);
    assert.equal(res.body.length, 4);
    const firstLead = res.body.find((lead) => lead.id === firstLeadId);
    assert.equal(firstLead.owner_name, 'User 2');
    assert.equal(firstLead.notes_count, 2);
    assert.equal(queryCount, 2, 'one auth query and one joined lead query, regardless of lead count');
  } finally {
    db.prepare = originalPrepare;
    await server.close();
    db.close();
  }
});
