# Lead Desk incident report

I reproduced the six original bugs against the starter at `5f0bd3d`. To check the starter, I copied the initial regression suite and helpers into an isolated archive of that commit, installed the locked dependencies, and ran `TZ=UTC node --test "test/**/*.test.js"`. The starter passed 8 of 22 tests. The first submission passed all 22. The follow-up checks below also cover leap day, an older notes writer during rollout, and retry after an outbox write fails.

## 1. The morning digest missed overnight leads

**Reproduction.** The digest test fixes the scheduler at 9:00 a.m. IST on January 15 and inserts leads just before the January 14 IST midnight, exactly at the start, throughout the day and at the start of January 15.

**Cause and fix.** The start was parsed without an offset, so it used the runtime's local time. The end already specified IST. On a UTC process this dropped the first five hours and thirty minutes of the IST day. `server/lib/ist.js` builds explicit India calendar boundaries. `server/lib/digest.js` queries canonical UTC timestamps from midnight inclusive to the next midnight exclusive. The same helper supports the dashboard.

**Evidence.** `test/digest.test.js` returned 2 leads instead of 4 on the starter. After `f8b24b0`, it returns 4 in the expected order and writes the corresponding summary. A separate year rollover test checks an empty December 31 digest.
Consecutive summaries across February 29 and March 1 also contain each lead exactly once.

References include [AWS Lambda environment variables](https://docs.aws.amazon.com/lambda/latest/dg/configuration-envvars.html) and [ECMAScript Date.parse](https://tc39.es/ecma262/multipage/numbers-and-dates.html#sec-date.parse).

## 2. The “Leads today” count reset

**Reproduction.** I queried a fresh app instance after another instance had accepted a lead, and checked the count on each side of IST midnight without submitting a new lead.

**Cause and fix.** The counter lived in each app process. Cold starts began at zero, another instance could not see the counter, and only a submission could trigger rollover. `GET /api/stats` now counts persisted rows in today's IST window on every request. The injected clock also supplies the timestamp for newly accepted enquiries.

**Evidence.** The starter returned zero for existing leads. The three regressions in `test/stats.test.js` now pass, including shared data and midnight rollover. See `f8b24b0` and `38b120f`.

Reference includes [AWS Lambda stateless design](https://docs.aws.amazon.com/lambda/latest/dg/concepts-application-design.html).

## 3. The leads list slowed down

**Reproduction.** I counted SQL executions while requesting the list. The starter needed 7 statements for the four-lead regression fixture and 669 for the 400-lead seed, including the user lookup.

**Cause and fix.** The route queried the owner for each assigned lead and counted notes separately for every lead. A single scoped result query now left-joins the owner and aggregated note counts. Unassigned leads still have a null owner, and leads with no notes have a count of zero. Migration `004` indexes note lookup and lead creation time. Both indexes serve the changed queries, including the digest and daily count.

**Evidence.** `test/lead-list.test.js` measures 2 statements at both 4 and 400 leads and checks all returned IDs in newest-first order. The measured benefit is fewer SQL executions. Local testing did not measure the hosted database's network latency. See `d8b2cd9`.

References include [SQLite SELECT](https://www.sqlite.org/lang_select.html) and [EXPLAIN QUERY PLAN](https://www.sqlite.org/eqp.html).

## 4. Managers could see the other team's leads

**Reproduction.** With local sales and accounts fixtures, the starter listed an accounts lead for a sales manager and returned 200 when that manager requested its details.

**Cause and fix.** `leadScope` gave managers the same access as admins. Detail and note routes also looked up the lead by ID alone. The list, detail and note routes now all use the same role and ownership scope. Missing and out-of-scope leads return 404. The demo identity selector still supplies the user for the assessment.

**Evidence.** The coverage in `test/access.test.js` verifies both manager teams, member ownership and unassigned cases, admin access, signed-out responses, and that denied note writes add no rows. See `f51842c`.

## 5. Note text disappeared after migration

**Reproduction.** I inserted a note on the old schema and applied the original migration `003`. Its `content` was null. A fresh seed reproduced the symptom for a second reason.

**Cause and fix.** Migration `003` added a nullable column and copied `body` only for rows where `content` was already present. Migration `005` repairs null values without overwriting edited content. The seed runs after migrations, so it now writes both fields, as the note API already does.

**Evidence.** `test/migrations.test.js` gets `[null, 'Edited wording']` on the starter, and `['Existing note', 'Edited wording']` after the fix. Re-running migrations applies nothing. A separate test starts with the real seed script and reads seeded and newly written note text through the API. See `9c45af8`.

During a mixed-version upgrade, an older writer can still insert a note with only
`body` after the migration has run. The detail route falls back to `body` only
when `content` is null. The rollout regression covers that case and preserves the edited text on other notes.

Concurrent startup also exposed a stale migration check. One instance could apply the migration after another had read the ledger, then the second would attempt the same SQL. The runner now takes the SQLite write lock and rechecks the ledger before applying each pending file. A two-connection regression reproduces the old startup error and verifies that each migration is recorded once.

## 6. One enquiry could create two leads and two thank-yous

**Reproduction.** I overlapped requests with the same submission ID while the first email attempt was pending. With the starter, the second request returned 201 and the pair produced two leads and two thank-yous.

**Cause and fix.** The form supplied a reusable submission ID, but the API sent mail and inserted on every request. Migration `006` archives the duplicate historical keys before adding SQLite uniqueness. It preserves all lead IDs and notes and uses the lowest lead ID as the canonical replay target. The API now commits a new lead and its thank-you outbox row together. An identical replay returns the original ID with 200 and adds no outbox row. An incompatible payload returns 409. Missing and null IDs remain independent submissions. The form also prevents repeat submission while the request is pending.

**Evidence.** `test/duplicates.test.js` checks separate connections, reopening the database, conflicting payloads, distinct and absent keys, and a rejected outbox insert. On the first submitted version, that failure left a lead without an outbox row. Now both writes roll back. A retry with the same key creates one lead and one outbox row. `test/migrations.test.js` exercises the upgrade with historical duplicates and checks the linked notes and foreign keys.

I also held a write transaction open in one local Node process while a second process tried to claim the same key. Previously SQLite returned a lock error immediately. File-backed connections now wait up to five seconds for transient writer locks. In the two-process check, the second insert waited for the first commit and took the replay path with one lead in the database.

The atomic guarantee covers the local outbox. If a real provider is connected, a separate sender would consume committed outbox rows and handle delivery retries.

References include [SQLite UPSERT](https://www.sqlite.org/lang_upsert.html), [unique indexes](https://www.sqlite.org/lang_createindex.html#unique_indexes) and [AWS transactional outbox guidance](https://docs.aws.amazon.com/prescriptive-guidance/latest/cloud-design-patterns/transactional-outbox.html).

## Verification and demo

- The [regression baseline workflow](https://github.com/areycruzer/lead-desk/actions/workflows/regression-baseline.yml) runs the same six named tests on the pinned starter and the repaired app. Its run summary shows the original assertion values and confirms that all six cases pass after the repairs.
- From a clean archive, `npm ci`, `npm run seed`, `npm run migrate` and `npm run build` succeeded. The second migration run reported nothing to apply.
- All 24 tests passed on Node 22.23.5, 24.23.0 and 26.14.0. Node 26 also passed under UTC, Asia/Kolkata and America/Los_Angeles. The quoted test glob preserves test discovery on the supported Node 22 and 24 versions.
- In Chrome I loaded the dashboard, triggered yesterday's digest, submitted an enquiry, checked that the count incremented, opened the new lead, added a note, read a seeded note and switched between Asha, Ravi, Meera and Kabir. The local outbox contained separate summary and thank-you entries.
- In a separate Chrome check, the form blocked a second submission while the first request was pending. After an outbox write failure it retained input, accepted a retry, and produced one lead and one local thank-you.
- To repeat the walkthrough, follow the [README](README.md), start both servers, and visit `http://localhost:5173`. Switch to Meera to see accounts leads, Ravi to see sales leads and Asha to see both. Open a lead to check note text. Use the Enquiry form and the dashboard digest button to create two different kinds of outbox records.
