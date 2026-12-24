import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer } from './helpers.js';

const enquiry = {
  name: 'Test Person',
  email: 'test@mail.example',
  message: 'Hello',
  submission_id: 'same-submission',
};

test('concurrent retries with one submission id create one lead and one email', async () => {
  const server = await startTestServer();
  const { db } = server;
  try {
    const responses = await Promise.all([
      server.request('/api/leads', { method: 'POST', body: enquiry }),
      server.request('/api/leads', { method: 'POST', body: enquiry }),
    ]);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM leads').get().n, 1);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM outbox').get().n, 1);
    assert.deepEqual(responses.map((res) => res.status).sort(), [200, 201]);
    assert.equal(new Set(responses.map((res) => res.body.id)).size, 1);
  } finally {
    await server.close();
    db.close();
  }
});

test('different submission ids still create separate leads and emails', async () => {
  const server = await startTestServer();
  const { db } = server;
  try {
    const responses = await Promise.all([
      server.request('/api/leads', { method: 'POST', body: { ...enquiry, submission_id: 'first' } }),
      server.request('/api/leads', { method: 'POST', body: { ...enquiry, submission_id: 'second' } }),
    ]);
    assert.deepEqual(responses.map((res) => res.status), [201, 201]);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM leads').get().n, 2);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM outbox').get().n, 2);
  } finally {
    await server.close();
    db.close();
  }
});
