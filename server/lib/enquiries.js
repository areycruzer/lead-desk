import { enqueueMail } from './mailer.js';

export function saveEnquiry(db, { enquiry, submissionId, createdAt }) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const { name, email, phone, message, team } = enquiry;
    const created = db.prepare(`
      INSERT INTO leads (name, email, phone, message, team, submission_id, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(submission_id) DO NOTHING
      RETURNING id
    `).get(name, email, phone, message, team, submissionId, createdAt);

    let result;
    if (created) {
      enqueueMail(db, {
        to: email,
        subject: 'Thanks for your enquiry',
        body: `Hi ${name}, thanks for getting in touch. Our ${team} team will reply shortly.`,
      });
      result = { status: 201, body: { id: created.id } };
    } else {
      const original = db.prepare('SELECT id, name, email, phone, message, team FROM leads WHERE submission_id = ?')
        .get(submissionId);
      const changed = Object.keys(enquiry).some((field) => enquiry[field] !== original[field]);
      result = changed
        ? { status: 409, body: { error: 'Submission ID is already in use for a different enquiry' } }
        : { status: 200, body: { id: original.id } };
    }
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
