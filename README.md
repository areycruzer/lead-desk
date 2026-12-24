# Lead Desk

Lead Desk collects enquiries from the contact forms on client websites, lists them for the sales and accounts teams, and emails the sales head a summary of the previous day's leads every morning.

## Requirements

- Node.js 22.13 or later (the app uses the built-in `node:sqlite` module)
- npm

No accounts, API keys or paid services are needed.

## Setup

```bash
npm install
npm run seed      # creates data/lead-desk.db with sample users and leads
```

Run the API and the web app in two terminals:

```bash
npm run server    # API on http://localhost:4000
npm run web       # web app on http://localhost:5173
```

Run the tests:

```bash
npm test
```

Use `npm ci` for a clean install from the lockfile. Run `npm run build` to build the web app.

[GitHub Actions](https://github.com/areycruzer/lead-desk/actions/workflows/ci.yml) runs
the build and the full test suite on Node.js 22 and 24. Each job tests in UTC and
Asia/Kolkata to check that the same business day is used across runtime time zones.

The [regression baseline workflow](https://github.com/areycruzer/lead-desk/actions/workflows/regression-baseline.yml)
runs one test per incident on the original starter and the repaired app. Open a
run's summary to see the six expected assertion failures and the six passes.

### Regression tests by incident

| Incident | Regression test |
|---|---|
| Overnight leads missing from the digest | [Digest date boundaries](test/digest.test.js) |
| Dashboard count resets | [Persistent daily count](test/stats.test.js) |
| Slow leads list | [Database query count](test/lead-list.test.js) |
| Cross-team lead access | [List, detail, and note permissions](test/access.test.js) |
| Blank notes | [Migration and mixed-version note writes](test/migrations.test.js) |
| Duplicate enquiries or thank-yous | [Replay and outbox rollback](test/duplicates.test.js) |

See the [incident report](INCIDENTS.md) for the causes and verification results.

## Using the app

There is no login screen. Pick a user from the "Signed in as" menu at the top; the web app sends that user's id in the `x-user-id` header.
The selector simulates identity for the assessment. Admins see all leads, managers
see their team's leads, and members see their own team's unassigned leads and those assigned to them.

| User | Role | Team |
|---|---|---|
| Asha Rao | admin | sales |
| Ravi Menon | manager | sales |
| Meera Shah | manager | accounts |
| Kabir Singh | member | sales |
| Neha Iyer | member | accounts |

The "Enquiry form" page is the same form that is embedded on client websites.
It disables repeat submissions while a request is in progress. The API saves the
new lead and its thank-you message in one local database transaction.

Emails are not really sent. They are written to the `outbox` table, so you can see them with any SQLite viewer or with:

```bash
node -e "const {DatabaseSync}=require('node:sqlite');console.table(new DatabaseSync('data/lead-desk.db').prepare('select * from outbox order by id desc limit 10').all())"
```

## Project layout

```
server/
  app.js              routes
  db.js               database connection and migration runner
  migrate.js          applies pending migrations (npm run migrate)
  seed.js             sample data
  lib/access.js       who can see which leads
  lib/digest.js       daily lead summary
  lib/mailer.js       email sending
  migrations/         SQL migrations, applied in name order
web/src/              React app
test/                 tests (node:test)
```

## Database changes

Add a new numbered file to `server/migrations/`. The runner records each applied file in `schema_migrations` and never runs it again, so a migration that has already run in production must not be edited.

Run `npm run migrate` to upgrade an existing database. The API startup also applies pending
migrations. To try seed data with a separate database, set the same `DB_PATH` for both the
seed command and the API.

## Production

- The API runs on AWS Lambda in Mumbai (ap-south-1). The digest and dashboard use IST calendar days regardless of the runtime's time zone.
- Lambda runs several copies of the API at the same time and routes each request to any of them. Copies that sit idle are frozen and later shut down.
- The database is a hosted SQLite service. Every query is a network round trip of about 10 ms.
- A scheduler calls `POST /api/internal/digest` every day at 9:00 AM IST.
- The enquiry form is embedded on several client websites. Mobile users on slow connections often tap Send more than once.
- The original deployment had already applied migrations `001` to `003`. This repair upgrades them with forward migrations.
