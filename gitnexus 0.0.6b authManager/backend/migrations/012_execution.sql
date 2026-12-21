-- Only an explicit agreement allows the publisher to omit a public URL.
ALTER TABLE placement_proposals ADD COLUMN allow_reference boolean NOT NULL DEFAULT false,
  ADD COLUMN platform_url text;
ALTER TABLE booking_publications
  ALTER COLUMN publication_url DROP NOT NULL,
  ADD COLUMN evidence_reference varchar(500),
  ADD COLUMN platform_url text,
  ADD CONSTRAINT publication_evidence CHECK (
    (publication_url IS NOT NULL AND evidence_reference IS NULL) OR
    (publication_url IS NULL AND evidence_reference IS NOT NULL AND length(trim(evidence_reference)) > 0)
  ),
  ADD CONSTRAINT publication_booking_pair UNIQUE (booking_id, id);

CREATE TABLE booking_execution_events (
  id serial PRIMARY KEY,
  booking_id integer NOT NULL REFERENCES campaign_platforms ON DELETE CASCADE,
  original_start date NOT NULL,
  original_end date NOT NULL,
  publication_id integer,
  actor_id integer REFERENCES users,
  kind text NOT NULL CHECK (kind IN ('material_late','review_late','proof_late','change_pending',
    'checked','unreachable','issue','reply','resolved','escalated','assessment')),
  note varchar(1000) NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (booking_id, publication_id) REFERENCES booking_publications(booking_id, id),
  CHECK ((actor_id IS NULL) = (kind IN ('material_late','review_late','proof_late','change_pending'))),
  CHECK (actor_id IS NULL OR length(trim(note)) > 0)
);
CREATE UNIQUE INDEX execution_delay_once ON booking_execution_events(booking_id, original_start, kind)
  WHERE actor_id IS NULL;
CREATE INDEX execution_events_by_booking ON booking_execution_events(booking_id, id DESC);

-- Never reveal an unsubmitted draft to a publisher. A pause is recorded separately
-- from a missed handoff. A failed manual check is not evidence of removal.
CREATE VIEW booking_execution AS
SELECT b.id AS booking_id, b.start_date, b.end_date, b.status, proof.id AS publication_id,
  CASE WHEN b.status = 'approved' AND b.actual_start_date IS NULL THEN
    CASE
      WHEN ad.status = 'approved' AND proof.id IS NULL AND b.end_date < d.today THEN 'proof_late'
      WHEN ad.status = 'approved' THEN NULL
      WHEN paused.id IS NOT NULL AND b.start_date <= d.today THEN 'change_pending'
      WHEN ch.id IS NOT NULL THEN NULL
      WHEN ad.status = 'submitted' AND b.start_date <= d.today THEN 'review_late'
      WHEN ad.status IS DISTINCT FROM 'submitted' AND b.start_date - coalesce(t.material_days, 1) < d.today THEN 'material_late'
    END
  END AS delay,
  CASE WHEN proof.status = 'confirmed' AND b.status = 'approved' AND d.today <= b.end_date
      AND b.end_date > b.start_date THEN
    CASE WHEN d.today = b.end_date AND checks.last_check IS DISTINCT FROM b.end_date THEN b.end_date
      WHEN d.today < b.end_date AND midpoint.due < b.end_date
        AND (checks.last_check IS NULL OR checks.last_check < midpoint.due) THEN midpoint.due
      WHEN d.today < b.end_date THEN b.end_date END
  END AS check_due,
  last_event.id AS previous_id, last_event.kind, last_event.actor_id,
  last_event.created_at AS last_at, d.today
FROM campaign_platforms b
JOIN placement_proposals t ON t.id = b.proposal_id
CROSS JOIN LATERAL (SELECT (now() AT TIME ZONE 'UTC')::date AS today) d
CROSS JOIN LATERAL (SELECT b.start_date + (b.end_date - b.start_date + 1) / 2 AS due) midpoint
LEFT JOIN LATERAL (
  SELECT id FROM booking_changes WHERE booking_id = b.id AND original_start = b.start_date
    AND (created_at AT TIME ZONE 'UTC')::date < b.start_date
    AND (decided_at IS NULL OR (decided_at AT TIME ZONE 'UTC')::date >= b.start_date)
  LIMIT 1
) paused ON true
LEFT JOIN booking_changes ch ON ch.booking_id = b.id AND ch.status = 'pending'
LEFT JOIN LATERAL (SELECT status FROM booking_creatives WHERE booking_id = b.id AND status <> 'draft'
  ORDER BY version DESC LIMIT 1) ad ON true
LEFT JOIN LATERAL (SELECT id, status FROM booking_publications WHERE booking_id = b.id
  ORDER BY id DESC LIMIT 1) proof ON true
LEFT JOIN LATERAL (SELECT (created_at AT TIME ZONE 'UTC')::date AS last_check FROM booking_execution_events
  WHERE booking_id = b.id AND publication_id = proof.id AND kind = 'checked' ORDER BY id DESC LIMIT 1) checks ON true
LEFT JOIN LATERAL (SELECT id, kind, actor_id, created_at FROM booking_execution_events
  WHERE booking_id = b.id AND actor_id IS NOT NULL ORDER BY id DESC LIMIT 1) last_event ON true;
