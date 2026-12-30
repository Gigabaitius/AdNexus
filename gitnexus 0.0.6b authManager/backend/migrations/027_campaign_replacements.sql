-- Separate from the shared request and negotiation history. Only one
-- decision per source. A declined replacement may itself be replaced.
CREATE UNIQUE INDEX placement_request_campaign_id ON placement_requests(campaign_id,id);
CREATE TABLE campaign_replacements (
  campaign_id integer NOT NULL,
  advertiser_id integer NOT NULL REFERENCES users,
  source_id integer PRIMARY KEY,
  replacement_id integer UNIQUE,
  decided_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (replacement_id IS NULL OR replacement_id <> source_id),
  FOREIGN KEY (campaign_id,source_id) REFERENCES placement_requests(campaign_id,id) ON DELETE CASCADE,
  FOREIGN KEY (campaign_id,replacement_id) REFERENCES placement_requests(campaign_id,id) ON DELETE CASCADE
);
