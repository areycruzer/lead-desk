import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../server/db.js';
import { createMailer } from '../server/lib/mailer.js';
import { startTestServer } from './helpers.js';

const enquiry = {
  name: 'Test Person',
  email: 'test@mail.example',
  message: 'Hello',
  submission_id: 'same-submission',
};

test('overlapping requests on separate database connections share one lead and one email', { timeout: 5000 }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'lead-desk-replay-'));
  const dbPath = join(dir, 'replay.db');
  const db = openDb(dbPath);
  const sendStarted = Promise.withResolvers();
  const allowSend = Promise.withResolvers();
  const mailer = createMailer(db, { delayMs: 0 });
  const first = await startTestServer({
    db,
    mailer: {
      async send(message) {
        sendStarted.resolve();
        await allowSend.promise;
        await mailer.send(message);
      },
    },
  });
  let secondDb;
  let second;
  let firstResponse;
  t.after(async () => {
    await first.close();
    if (second) await second.close();
    db.close();
    if (secondDb) secondDb.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const options = { method: 'POST', body: enquiry };
  const pending = first.request('/api/leads', options);
  try {
    // A response before mail indicates the winner never attempted the send.
    await Promise.race([sendStarted.promise, pending.then(() => assert.fail('send was never attempted'))]);
    secondDb = openDb(dbPath);
    second = await startTestServer({ db: secondDb });
    const replay = await second.request('/api/leads', options);
    assert.equal(replay.status, 200);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM outbox').get().n, 0);
    firstResponse = replay;
  } finally {
    allowSend.resolve();
    const created = await pending;
    if (firstResponse) {
      assert.equal(created.status, 201);
      assert.deepEqual(firstResponse.body, created.body);
    }
  }
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM leads').get().n, 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM outbox').get().n, 1);

  const reopenedDb = openDb(dbPath);
  const restarted = await startTestServer({ db: reopenedDb });
  try {
    assert.deepEqual(await restarted.request('/api/leads', options), firstResponse);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM outbox').get().n, 1);
  } finally {
    await restarted.close();
    reopenedDb.close();
  }
});

test('blank keys and changed payloads cannot create another lead or thank-you', async (t) => {
  const { db, request, close } = await startTestServer();
  t.after(async () => { await close(); db.close(); });
  const submit = (body) => request('/api/leads', { method: 'POST', body });
  assert.equal((await submit({ ...enquiry, submission_id: '  ' })).status, 400);
  assert.equal((await submit({ ...enquiry, submission_id: 123 })).status, 400);
  assert.equal((await submit({ ...enquiry, name: {} })).status, 400);
  const created = await submit(enquiry);
  assert.equal(created.status, 201);
  assert.equal((await submit({ ...enquiry, message: 'Changed message' })).status, 409);
  assert.deepEqual(await submit({ ...enquiry, name: '  Test Person  ' }), { status: 200, body: created.body });
  assert.equal(db.prepare('SELECT message FROM leads').get().message, 'Hello');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM outbox').get().n, 1);
});

test('missing and null keys are independent submissions', async (t) => {
  const { db, request, close } = await startTestServer();
  t.after(async () => { await close(); db.close(); });
  const submit = (submission_id) => request('/api/leads', { method: 'POST', body: { ...enquiry, submission_id } });
  const first = await submit(undefined);
  const second = await submit(null);
  assert.equal(first.status, 201);
  assert.equal(second.status, 201);
  assert.notEqual(first.body.id, second.body.id);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM leads WHERE submission_id IS NULL').get().n, 2);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM outbox').get().n, 2);
});

test('a failed thank-you leaves an accepted lead and a replay does not resend', async (t) => {
  let attempts = 0;
  const { db, request, close } = await startTestServer({
    mailer: {
      async send() {
        attempts += 1;
        throw new Error('Simulated mailer failure');
      },
    },
  });
  t.after(async () => { await close(); db.close(); });
  const options = { method: 'POST', body: enquiry };
  assert.equal((await request('/api/leads', options)).status, 500);
  const { id } = db.prepare('SELECT id FROM leads WHERE submission_id = ?').get(enquiry.submission_id);
  assert.deepEqual(await request('/api/leads', options), { status: 200, body: { id } });
  assert.equal(attempts, 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM leads').get().n, 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM outbox').get().n, 0);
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
