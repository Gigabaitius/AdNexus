-- New creative submissions pause during a reported loss of access. Record
-- dates in UTC and keep distinct interruptions, including same-day recovery.
CREATE TABLE platform_access_interruptions (
  id serial PRIMARY KEY,
  platform_id integer NOT NULL REFERENCES platforms ON DELETE CASCADE,
  lost_on date NOT NULL DEFAULT (now() AT TIME ZONE 'UTC')::date,
  restored_on date CHECK (restored_on >= lost_on)
);
CREATE UNIQUE INDEX one_open_interruption ON platform_access_interruptions(platform_id)
  WHERE restored_on IS NULL;
CREATE INDEX access_interruption_dates ON platform_access_interruptions(platform_id,lost_on,restored_on);

-- Existing losses start blocking handoffs at upgrade. Do not invent past outages.
INSERT INTO platform_access_interruptions(platform_id) SELECT id FROM platforms WHERE access_lost;

-- Each nullable fact is an observed success or failure. NULL is never a failure.
CREATE OR REPLACE VIEW placement_facts AS
SELECT o.booking_id, o.platform_id, o.advertiser, o.same_listing, o.final_day,
  CASE WHEN events.interrupted OR o.fault='advertiser' THEN NULL
    WHEN o.end_date < o.today THEN o.state='fulfilled' END AS fulfilled,
  CASE WHEN events.interrupted OR o.fault='advertiser' OR events.late_material
      OR ad.sent>o.start_date-coalesce(o.material_days,1) OR o.start_date>=o.today THEN NULL
    WHEN proof.sent IS NOT NULL THEN proof.sent<=o.start_date
    WHEN o.state='failed' AND o.fault IN ('publisher','both') AND ad.approved THEN false END AS on_time_proof,
  CASE WHEN events.interrupted OR o.fault='publisher' OR o.start_date-coalesce(o.material_days,1)>=o.today THEN NULL
    WHEN ad.sent<=o.start_date-coalesce(o.material_days,1) THEN true
    -- A blocked handoff at the UTC cutoff is not a missed obligation.
    WHEN EXISTS (SELECT FROM platform_access_interruptions i WHERE i.platform_id=o.platform_id
      AND i.lost_on<=o.start_date-coalesce(o.material_days,1)
      AND (i.restored_on IS NULL OR i.restored_on>o.start_date-coalesce(o.material_days,1))) THEN NULL
    WHEN ad.sent IS NOT NULL THEN false
    WHEN events.late_material OR (o.state='failed' AND o.fault IN ('advertiser','both')) THEN false END AS on_time_material,
  CASE WHEN events.interrupted OR o.fault='publisher' THEN 0 ELSE decisions.timely END AS timely_decisions,
  CASE WHEN events.interrupted OR o.fault='publisher' THEN 0 ELSE decisions.total END AS decision_count,
  (o.state='failed' AND o.fault IN ('publisher','both')) AS publisher_failure,
  (o.state='failed' AND o.fault IN ('advertiser','both')) AS advertiser_failure
FROM reputation_outcomes o
CROSS JOIN LATERAL (
  SELECT coalesce(bool_or(kind IN ('unreachable','change_pending')),false) AS interrupted,
    coalesce(bool_or(kind='material_late' AND original_start=o.start_date),false) AS late_material
  FROM booking_execution_events WHERE booking_id=o.booking_id
) events
CROSS JOIN LATERAL (
  SELECT min((submitted_at AT TIME ZONE 'UTC')::date) AS sent, bool_or(status='approved') AS approved
  FROM booking_creatives WHERE booking_id=o.booking_id AND status<>'draft'
) ad
CROSS JOIN LATERAL (
  SELECT min((submitted_at AT TIME ZONE 'UTC')::date) AS sent FROM booking_publications
    WHERE booking_id=o.booking_id AND status='confirmed'
) proof
CROSS JOIN LATERAL (
  SELECT count(*) FILTER (WHERE answered<=due) AS timely, count(*) AS total
  FROM (
    SELECT (submitted_at AT TIME ZONE 'UTC')::date + o.response_days AS due,
      (reviewed_at AT TIME ZONE 'UTC')::date AS answered
    FROM booking_publications WHERE booking_id=o.booking_id
    UNION ALL
    SELECT (submitted_at AT TIME ZONE 'UTC')::date + o.response_days,
      (reviewed_at AT TIME ZONE 'UTC')::date FROM booking_reports WHERE booking_id=o.booking_id
  ) responses
  WHERE due < o.today AND (answered IS NOT NULL OR (o.fault IN ('advertiser','both')
    AND due < (o.opened_at AT TIME ZONE 'UTC')::date))
) decisions
-- An interruption removes timing data. It cannot erase an independent finding of fault.
WHERE (NOT events.interrupted AND o.state<>'failed') OR
  (o.state='failed' AND o.fault IN ('publisher','advertiser','both'));
