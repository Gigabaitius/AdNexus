-- Record who opened the private evidence, without copying its contents.
CREATE TABLE ad_evidence_views (
  campaign_id integer NOT NULL,
  version integer NOT NULL,
  review_round integer NOT NULL CHECK (review_round > 0),
  reviewer_id integer NOT NULL REFERENCES users,
  opened_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (campaign_id, version, review_round, reviewer_id),
  FOREIGN KEY (campaign_id, version) REFERENCES campaign_ad_objects ON DELETE CASCADE
);

-- A report concerns an approved version. Its review never rewrites the approval
-- or the terms already accepted by participants.
CREATE TABLE ad_object_reports (
  id serial PRIMARY KEY,
  campaign_id integer NOT NULL,
  version integer NOT NULL,
  request_id integer NOT NULL REFERENCES placement_requests ON DELETE CASCADE,
  reporter_id integer NOT NULL REFERENCES users,
  reason text NOT NULL CHECK (reason IN ('changed_offer','redirect')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  state text NOT NULL DEFAULT 'pending'
    CHECK (state IN ('pending','cleared','changed_offer','redirect','archived')),
  decided_at timestamptz,
  reviewer_id integer REFERENCES users,
  FOREIGN KEY (campaign_id, version) REFERENCES campaign_ad_objects ON DELETE CASCADE,
  UNIQUE (campaign_id, version, reporter_id),
  CHECK ((state = 'pending') = (decided_at IS NULL)),
  CHECK ((state IN ('pending','archived')) = (reviewer_id IS NULL)),
  CHECK (reviewer_id <> reporter_id)
);
CREATE UNIQUE INDEX ad_object_hold ON ad_object_reports(campaign_id,version)
  WHERE state IN ('pending','changed_offer','redirect');
CREATE INDEX ad_report_queue ON ad_object_reports(id) WHERE state='pending';
