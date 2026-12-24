import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb, migrate } from '../server/db.js';
import { digestWindow, runDigest } from '../server/lib/digest.js';
import { createMailer } from '../server/lib/mailer.js';

function addLead(db, name, createdAt) {
  db.prepare('INSERT INTO leads (name, email, message, team, created_at) VALUES (?, ?, ?, ?, ?)').run(
    name,
    `${name.toLowerCase().replaceAll(' ', '.')}@mail.example`,
    'Hello',
    'sales',
    createdAt,
  );
}

test('daily digest covers the full previous IST calendar day at midnight boundaries', async () => {
  const db = openDb(':memory:');
  migrate(db);
  try {
    const now = new Date('2026-01-15T03:30:00.000Z'); // 9:00 AM IST on 15 January
    addLead(db, 'Before midnight', '2026-01-13T18:29:59.999Z');
    addLead(db, 'At midnight', '2026-01-13T18:30:00.000Z');
    addLead(db, 'After midnight', '2026-01-13T19:00:00.000Z'); // 00:30 IST on 14 January
    addLead(db, 'Late evening', '2026-01-14T18:00:00.000Z'); // 23:30 IST on 14 January
    addLead(db, 'Last millisecond', '2026-01-14T18:29:59.999Z');
    addLead(db, 'Next day', '2026-01-14T18:30:00.000Z');

    const result = await runDigest(db, createMailer(db, { delayMs: 0 }), now);
    assert.equal(result.date, '2026-01-14');
    assert.equal(result.count, 4);
    const names = ['At midnight', 'After midnight', 'Late evening', 'Last millisecond'];
    assert.deepEqual(result.leads.map((lead) => lead.name), names);
    const email = db.prepare('SELECT subject, body FROM outbox').get();
    assert.equal(email.subject, 'Lead summary for 2026-01-14');
    assert.deepEqual(email.body.split('\n').slice(1).map((line) => line.slice(2, line.indexOf(' ('))), names);

    const { start } = digestWindow(now);
    assert.equal(start.toISOString(), '2026-01-13T18:30:00.000Z');
  } finally {
    db.close();
  }
});

test('the first morning of the year can send an empty digest for December 31', async (t) => {
  const db = openDb();
  t.after(() => db.close());
  migrate(db);
  const now = new Date('2026-01-01T03:30:00.000Z');
  assert.deepEqual(await runDigest(db, createMailer(db, { delayMs: 0 }), now), {
    date: '2025-12-31', count: 0, leads: [],
  });
  assert.equal(db.prepare('SELECT body FROM outbox').get().body, 'No new leads on 2025-12-31.');
});

test('leap day and the following day appear in consecutive IST digests exactly once', async (t) => {
  const db = openDb();
  t.after(() => db.close());
  migrate(db);
  addLead(db, 'Leap midnight', '2028-02-28T18:30:00.000Z');
  addLead(db, 'March midnight', '2028-02-29T18:30:00.000Z');
  const mailer = createMailer(db, { delayMs: 0 });
  const marchFirst = await runDigest(db, mailer, new Date('2028-03-01T03:30:00.000Z'));
  const marchSecond = await runDigest(db, mailer, new Date('2028-03-02T03:30:00.000Z'));
  assert.equal(marchFirst.date, '2028-02-29');
  assert.deepEqual(marchFirst.leads.map(({ name }) => name), ['Leap midnight']);
  assert.equal(marchSecond.date, '2028-03-01');
  assert.deepEqual(marchSecond.leads.map(({ name }) => name), ['March midnight']);
});
