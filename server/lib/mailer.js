// The demo stores outgoing messages in SQLite.
export function enqueueMail(db, { to, subject, body }) {
  db.prepare('INSERT INTO outbox (to_addr, subject, body) VALUES (?, ?, ?)').run(to, subject, body);
}

// The digest retains the asynchronous mail interface.
export function createMailer(db, { delayMs = 25 } = {}) {
  return {
    async send(message) {
      await new Promise((resolve) => setTimeout(resolve, delayMs));
      enqueueMail(db, message);
    },
  };
}
