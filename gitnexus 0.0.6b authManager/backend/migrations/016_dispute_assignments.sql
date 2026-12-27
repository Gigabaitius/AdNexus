-- Record changes after opening. Existing cases start at revision zero.
CREATE TABLE dispute_assignments (
  id serial PRIMARY KEY,
  case_id integer NOT NULL REFERENCES booking_disputes ON DELETE CASCADE,
  previous_id integer REFERENCES users,
  reviewer_id integer REFERENCES users,
  changed_by integer REFERENCES users, -- null for a background replacement
  changed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (previous_id IS DISTINCT FROM reviewer_id)
);
CREATE INDEX dispute_assignments_case ON dispute_assignments(case_id, id DESC);
