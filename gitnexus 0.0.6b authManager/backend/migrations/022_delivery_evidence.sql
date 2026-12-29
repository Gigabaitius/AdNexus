-- Observations are attached to the original proof. The issue/reply/resolution
-- workflow still controls who can act, tasks and whether acceptance is blocked.
ALTER TABLE booking_execution_events
  ADD COLUMN observation text,
  ADD COLUMN replacement_url varchar(2048),
  ADD CONSTRAINT observation_kind CHECK (observation IS NULL OR
    (publication_id IS NOT NULL AND actor_id IS NOT NULL AND
      ((kind='issue' AND observation='removed') OR
       (kind='reply' AND observation='republished') OR
       (kind='checked' AND observation='live_again')))),
  ADD CONSTRAINT replacement_link CHECK (replacement_url IS NULL OR
    (observation IS NOT DISTINCT FROM 'republished' AND replacement_url ~ '^https?://[^[:space:]]+$')),
  ADD CONSTRAINT observed_publication_event UNIQUE (booking_id,publication_id,id);

-- Reviewed amount is already immutable on the report. Keep the last problem
-- event the advertiser acknowledged together with it. Never backfill assent.
ALTER TABLE booking_reports
  ADD COLUMN acceptance_checked boolean NOT NULL DEFAULT false,
  ADD COLUMN acceptance_event_id integer,
  ADD FOREIGN KEY (booking_id,publication_id,acceptance_event_id)
    REFERENCES booking_execution_events(booking_id,publication_id,id),
  ADD CONSTRAINT reviewed_delivery CHECK (
    (NOT acceptance_checked AND acceptance_event_id IS NULL) OR
    (acceptance_checked AND status='confirmed'));

-- One independent basis per ruling, including a fresh one on appeal.
ALTER TABLE booking_disputes ADD COLUMN delivery_basis jsonb
  CHECK (delivery_basis IS NULL OR (ruled_at IS NOT NULL AND jsonb_typeof(delivery_basis)='object'));
