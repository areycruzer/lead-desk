CREATE TABLE archived_submission_ids (
  lead_id INTEGER PRIMARY KEY REFERENCES leads(id),
  submission_id TEXT NOT NULL
);

-- Keep the earliest lead as the replay target and preserve historical associations.
INSERT INTO archived_submission_ids (lead_id, submission_id)
SELECT id, submission_id FROM leads
WHERE submission_id IS NOT NULL
  AND id NOT IN (
    SELECT MIN(id) FROM leads WHERE submission_id IS NOT NULL GROUP BY submission_id
  );

UPDATE leads SET submission_id = NULL WHERE id IN (SELECT lead_id FROM archived_submission_ids);

CREATE UNIQUE INDEX leads_by_submission_id ON leads(submission_id);
