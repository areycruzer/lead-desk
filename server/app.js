import express from 'express';
import { createMailer } from './lib/mailer.js';
import { leadScope } from './lib/access.js';
import { runDigest } from './lib/digest.js';
import { istDateString, istDayWindow } from './lib/ist.js';

const TEAMS = ['sales', 'accounts'];

export function createApp({ db, mailer = createMailer(db), clock = () => new Date() } = {}) {
  const app = express();
  app.use(express.json());

  function currentUser(req) {
    const id = Number(req.get('x-user-id'));
    if (!id) return null;
    return db.prepare('SELECT * FROM users WHERE id = ?').get(id) ?? null;
  }

  function requireUser(req, res, next) {
    const user = currentUser(req);
    if (!user) return res.status(401).json({ error: 'Not signed in' });
    req.user = user;
    next();
  }

  function requireLead(req, res, next) {
    const { where, params } = leadScope(req.user);
    const lead = db.prepare(`SELECT * FROM leads WHERE leads.id = ? AND (${where})`)
      .get(Number(req.params.id), ...params);
    if (!lead) return res.status(404).json({ error: 'Lead not found' });
    req.lead = lead;
    next();
  }

  app.get('/api/health', (req, res) => res.json({ ok: true }));

  app.get('/api/users', (req, res) => {
    res.json(db.prepare('SELECT id, name, role, team FROM users ORDER BY id').all());
  });

  // Public enquiry form.
  app.post('/api/leads', async (req, res) => {
    const { name, email, phone, message, team, submission_id } = req.body ?? {};
    if (typeof name !== 'string' || !name.trim() || typeof email !== 'string' || !email.includes('@')
        || typeof message !== 'string' || !message.trim()) {
      return res.status(400).json({ error: 'Name, a valid email and a message are required' });
    }
    if (phone != null && typeof phone !== 'string') {
      return res.status(400).json({ error: 'Phone must be a string' });
    }
    if (submission_id != null && (typeof submission_id !== 'string' || !submission_id.trim())) {
      return res.status(400).json({ error: 'Submission ID must be a nonblank string' });
    }
    const enquiry = {
      name: name.trim(), email: email.trim(), phone: phone ?? null, message: message.trim(),
      team: TEAMS.includes(team) ? team : 'sales',
    };

    const created = db.prepare(`
      INSERT INTO leads (name, email, phone, message, team, submission_id, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(submission_id) DO NOTHING
      RETURNING id
    `).get(enquiry.name, enquiry.email, enquiry.phone, enquiry.message, enquiry.team,
      submission_id ?? null, clock().toISOString());
    if (!created) {
      const original = db.prepare('SELECT id, name, email, phone, message, team FROM leads WHERE submission_id = ?')
        .get(submission_id);
      if (Object.keys(enquiry).some((field) => enquiry[field] !== original[field])) {
        return res.status(409).json({ error: 'Submission ID is already in use for a different enquiry' });
      }
      return res.json({ id: original.id });
    }

    // The committed insert is the claim. Only its winner attempts delivery.
    await mailer.send({
      to: enquiry.email,
      subject: 'Thanks for your enquiry',
      body: `Hi ${enquiry.name}, thanks for getting in touch. Our ${enquiry.team} team will reply shortly.`,
    });
    res.status(201).json({ id: created.id });
  });

  app.get('/api/stats', (req, res) => {
    const { start, end } = istDayWindow(istDateString(clock()));
    const { count } = db
      .prepare('SELECT COUNT(*) AS count FROM leads WHERE created_at >= ? AND created_at < ?')
      .get(start.toISOString(), end.toISOString());
    res.json({ leadsToday: count });
  });

  app.get('/api/leads', requireUser, (req, res) => {
    const scope = leadScope(req.user);
    const leads = db
      .prepare(`SELECT leads.*, users.name AS owner_name, COALESCE(note_counts.total, 0) AS notes_count
                FROM leads
                LEFT JOIN users ON users.id = leads.owner_id
                LEFT JOIN (
                  SELECT lead_id, COUNT(*) AS total FROM notes GROUP BY lead_id
                ) AS note_counts ON note_counts.lead_id = leads.id
                WHERE ${scope.where}
                ORDER BY leads.created_at DESC`)
      .all(...scope.params);

    res.json(leads);
  });

  app.get('/api/leads/:id', requireUser, requireLead, (req, res) => {
    const lead = req.lead;
    const notes = db
      .prepare(
        `SELECT notes.id, notes.content AS text, notes.created_at, users.name AS author
         FROM notes JOIN users ON users.id = notes.author_id
         WHERE notes.lead_id = ? ORDER BY notes.created_at`,
      )
      .all(lead.id);

    res.json({ ...lead, notes });
  });

  app.post('/api/leads/:id/notes', requireUser, requireLead, (req, res) => {
    const text = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
    if (!text) return res.status(400).json({ error: 'Note text is required' });

    const result = db
      .prepare('INSERT INTO notes (lead_id, author_id, body, content) VALUES (?, ?, ?, ?)')
      .run(req.lead.id, req.user.id, text, text);
    res.status(201).json({ id: Number(result.lastInsertRowid) });
  });

  // Called by the scheduler every morning at 9:00 AM IST.
  app.post('/api/internal/digest', async (req, res) => {
    res.json(await runDigest(db, mailer, clock()));
  });

  return app;
}
