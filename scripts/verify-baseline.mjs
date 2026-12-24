import assert from 'node:assert/strict';
import { appendFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { run } from 'node:test';

const cases = [
  {
    incident: 'Overnight digest',
    file: 'digest',
    name: 'daily digest covers the full previous IST calendar day at midnight boundaries',
    starter: 2,
    expected: 4,
  },
  {
    incident: 'Daily count',
    file: 'stats',
    name: 'stats count existing database leads in the current IST day',
    starter: { leadsToday: 0 },
    expected: { leadsToday: 1 },
  },
  {
    incident: 'Slow lead list',
    file: 'lead-list',
    name: 'lead list uses a constant number of queries and preserves display fields',
    starter: 7,
    expected: 2,
  },
  {
    incident: 'Cross-team visibility',
    file: 'access',
    name: 'manager lead list is restricted to their team',
    starter: [1, 2],
    expected: [1],
  },
  {
    incident: 'Blank migrated notes',
    file: 'migrations',
    name: 'new migration backfills notes that existed before the content column',
    starter: [null, 'Edited wording'],
    expected: ['Existing note', 'Edited wording'],
  },
  {
    incident: 'Repeated enquiries',
    file: 'duplicates',
    name: 'overlapping requests on separate database connections share one lead and one email',
    starter: [201, 201],
    expected: [200, 201],
  },
];

async function runRegressions(directory) {
  const results = new Map();
  const files = cases.map(({ file }) => resolve(directory, 'test', `${file}.test.js`));
  // These case names contain no regular expression metacharacters.
  const testNamePatterns = cases.map(({ name }) => new RegExp(`^${name}$`));
  for await (const { type, data } of run({ files, testNamePatterns, timeout: 30_000 })) {
    if (type !== 'test:pass' && type !== 'test:fail') continue;
    assert.ok(cases.some(({ name }) => name === data.name),
      `Unexpected test result for ${data.name}: ${data.details?.error?.cause ?? type}`);
    assert.ok(!results.has(data.name), `Duplicate result for ${data.name}`);
    assert.ok(!data.skip && !data.todo, `Regression did not run: ${data.name}`);
    results.set(data.name, { type, cause: data.details?.error?.cause });
  }
  assert.equal(results.size, cases.length, 'Every named regression must run');
  return results;
}

const starterDirectory = process.argv[2];
assert.ok(starterDirectory, 'Usage: node scripts/verify-baseline.mjs <starter checkout with current tests>');
assert.notEqual(resolve(starterDirectory), process.cwd(), 'Use a separate checkout for the starter');

process.env.TZ = 'UTC';
const starter = await runRegressions(starterDirectory);
const repaired = await runRegressions(process.cwd());
const lines = [
  '## Starter vs. repaired Lead Desk',
  '',
  'The same six incident tests ran on both versions in UTC.',
  '',
  '| Incident | Starter observed | Test expected | Repaired version |',
  '| --- | --- | --- | --- |',
];
for (const item of cases) {
  const before = starter.get(item.name);
  const after = repaired.get(item.name);
  assert.equal(before.type, 'test:fail', `Starter unexpectedly passed: ${item.incident}`);
  assert.equal(before.cause?.code, 'ERR_ASSERTION', `Unexpected starter error: ${item.incident}`);
  assert.deepEqual(before.cause.actual, item.starter, `Starter behavior changed: ${item.incident}`);
  assert.deepEqual(before.cause.expected, item.expected, `Wrong starter assertion: ${item.incident}`);
  assert.equal(after.type, 'test:pass', `Repaired regression failed: ${item.incident}: ${after.cause}`);
  lines.push(`| ${item.incident} | Failed with \`${JSON.stringify(before.cause.actual)}\` | \`${JSON.stringify(before.cause.expected)}\` | Passed |`);
}

const summary = lines.join('\n') + '\n';
process.stdout.write(summary);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
