-- A closed negotiation retains its original acceptance or pending state in history.
ALTER TABLE placement_requests
  ADD COLUMN closed_at timestamptz,
  ADD COLUMN closed_by integer REFERENCES users,
  ADD COLUMN close_reason varchar(500),
  ADD CONSTRAINT negotiation_closure CHECK (
    (closed_at IS NULL AND closed_by IS NULL AND close_reason IS NULL) OR
    (closed_at IS NOT NULL AND close_reason IS NOT NULL AND status IN ('pending','accepted'))
  );

CREATE TABLE placement_messages (
    id serial PRIMARY KEY,
    request_id integer NOT NULL REFERENCES placement_requests ON DELETE CASCADE,
    author_id integer NOT NULL REFERENCES users,
    client_id uuid NOT NULL,
    body varchar(1500) NOT NULL CHECK (length(trim(body)) > 0),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    UNIQUE (request_id, author_id, client_id)
);
CREATE INDEX placement_message_thread ON placement_messages(request_id, id DESC);

-- NULL means these conditions were not recorded on a pre-011 proposal.
ALTER TABLE placement_proposals
  ADD COLUMN position_name varchar(180),
  ADD COLUMN material_days integer CHECK (material_days BETWEEN 1 AND 90),
  ADD COLUMN proof_method varchar(300),
  ADD COLUMN acceptance varchar(500),
  ADD COLUMN valid_until date,
  ADD CONSTRAINT proposal_deadlines CHECK (valid_until <= start_date - material_days);

-- UTC dates are inclusive. Changed platform rules may shorten an offer, never extend it.
CREATE VIEW negotiation_windows AS
SELECT r.id AS request_id, t.id AS proposal_id, t.author_id,
  c.end_date - timing.lead_days + 1 - timing.period *
    ((timing.minimum + timing.period - 1) / timing.period) AS last_day,
  CASE WHEN t.id IS NOT NULL THEN least(t.valid_until,
    t.start_date - greatest(timing.lead_days, t.material_days)) END AS offer_until
FROM placement_requests r
JOIN campaigns c ON c.id = r.campaign_id
LEFT JOIN platform_availability av ON av.platform_id = r.platform_id
LEFT JOIN platform_pricing pp ON pp.platform_id = r.platform_id
CROSS JOIN LATERAL (
  SELECT greatest(av.advance_booking_days, 1) AS lead_days,
    greatest(pp.minimum_duration_days, 1) AS minimum,
    CASE r.price_period WHEN 'weekly' THEN 7 WHEN 'monthly' THEN 30 ELSE 1 END AS period
) timing
LEFT JOIN LATERAL (
  SELECT id, author_id, start_date, valid_until, material_days FROM placement_proposals
  WHERE request_id = r.id ORDER BY id DESC LIMIT 1
) t ON true;

CREATE TABLE placement_reminders (
  request_id integer NOT NULL REFERENCES placement_requests ON DELETE CASCADE,
  user_id integer NOT NULL REFERENCES users,
  action text NOT NULL,
  revision integer NOT NULL,
  due_on date NOT NULL,
  retry_at timestamptz NOT NULL,
  sent_at timestamptz,
  PRIMARY KEY (request_id, user_id, action, revision, due_on)
);
