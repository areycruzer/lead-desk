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
      'INSERT INTO leads (id, name, email, message, team, owner_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    );
    const insertNote = db.prepare('INSERT INTO notes (lead_id, author_id, body, content) VALUES (?, ?, ?, ?)');
    function addLeads(start, end) {
      for (let id = start; id <= end; id += 1) {
        const createdAt = new Date(Date.UTC(2026, 0, 1, 0, 0, id)).toISOString();
        insertLead.run(id, `Lead ${id}`, `lead${id}@mail.example`, 'Hello', 'sales', id === 1 ? 2 : null, createdAt);
      }
    }
    addLeads(1, 4);
    insertNote.run(1, 2, 'First note', 'First note');
    insertNote.run(1, 2, 'Second note', 'Second note');

    let queryCount = 0;
    db.prepare = (...args) => {
      const sql = originalPrepare(...args);
      for (const method of ['all', 'get', 'run', 'iterate']) {
        const execute = sql[method].bind(sql);
        sql[method] = (...params) => {
          queryCount += 1;
          return execute(...params);
        };
      }
      return sql;
    };
    for (const count of [4, 400]) {
      if (count === 400) addLeads(5, count);
      queryCount = 0;
      const res = await server.request('/api/leads', { userId: 1 });
      assert.equal(res.status, 200);
      assert.deepEqual(res.body.map((row) => row.id), Array.from({ length: count }, (_, i) => count - i));
      assert.equal(res.body.at(-1).owner_name, 'User 2');
      assert.equal(res.body.at(-1).notes_count, 2);
      assert.equal(res.body[0].owner_name, null);
      assert.equal(res.body[0].notes_count, 0);
      assert.equal(queryCount, 2, 'one user lookup and one data query at either list size');
    }
  } finally {
    db.prepare = originalPrepare;
    await server.close();
    db.close();
  }
});
