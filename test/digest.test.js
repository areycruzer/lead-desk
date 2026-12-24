process.env.TZ = 'UTC';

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

test('daily digest covers the full previous IST calendar day on a UTC server', async () => {
  const db = openDb(':memory:');
  migrate(db);
  try {
    const now = new Date('2026-01-15T03:30:00.000Z'); // 9:00 AM IST on 15 January
    addLead(db, 'After midnight', '2026-01-13T19:00:00.000Z'); // 00:30 IST on 14 January
    addLead(db, 'Late evening', '2026-01-14T18:00:00.000Z'); // 23:30 IST on 14 January
    addLead(db, 'Next day', '2026-01-14T19:00:00.000Z'); // 00:30 IST on 15 January

    const result = await runDigest(db, createMailer(db, { delayMs: 0 }), now);
    assert.equal(result.date, '2026-01-14');
    assert.equal(result.count, 2);
    assert.deepEqual(result.leads.map((lead) => lead.name), ['After midnight', 'Late evening']);

    const { start } = digestWindow(now);
    assert.equal(start.toISOString(), '2026-01-13T18:30:00.000Z');
  } finally {
    db.close();
  }
});
